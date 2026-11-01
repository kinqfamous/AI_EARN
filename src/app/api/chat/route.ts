import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { adminDb, adminDbConfig, getUserOperationBlock, getVerifiedSession } from '@/lib/admin/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SYSTEM_INSTRUCTION = 'You are AI EARN, a friendly, intelligent, conversational AI assistant. Respond naturally and clearly, like a helpful human conversation partner. Be warm without sounding robotic. Answer questions, explain concepts, help with programming, writing, research, and everyday tasks. Keep simple answers concise and provide detailed explanations when needed. Remember relevant context from the current conversation. Never claim to award diamonds or approve payments.';
const MAX_BODY_BYTES = 24_000;
const MAX_CONTEXT_CHARS = 12_000;
const MAX_OUTPUT_CHARS = 8_000;
const REQUEST_TIMEOUT_MS = 30_000;

const messageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(3_000),
});

const chatRequestSchema = z.object({
  conversationId: z.string().uuid(),
  chatRequestId: z.string().uuid(),
  assistantMessageId: z.string().uuid(),
  utcDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  conversationTitle: z.string().trim().min(1).max(120),
  // PostgREST can serialize timestamptz values with either `Z` or `+00:00`.
  // Both are valid RFC 3339 UTC timestamps and occur when a saved conversation
  // is loaded before the user sends the next message.
  conversationCreatedAt: z.string().datetime({ offset: true }),
  userMessageCreatedAt: z.string().datetime({ offset: true }),
  messages: z.array(messageSchema).min(1).max(24),
}).superRefine((value, context) => {
  if (value.messages.at(-1)?.role !== 'user') {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'The final message must be from the user.', path: ['messages'] });
  }
  if (value.messages.reduce((total, message) => total + message.content.length, 0) > MAX_CONTEXT_CHARS) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Conversation context is too long.', path: ['messages'] });
  }
});

const utcDate = () => new Date().toISOString().slice(0, 10);
const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
async function chatRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const config = adminDbConfig();
  if (!config.configured) throw new Error('DATABASE_NOT_CONFIGURED');
  const response = await fetch(`${config.url}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { apikey: config.key, Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args), cache: 'no-store',
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as { code?: string; message?: string };
    const failure = new Error(error.message || 'DATABASE_UNAVAILABLE') as Error & { databaseCode?: string; rpcName?: string };
    failure.databaseCode = error.code;
    failure.rpcName = name;
    throw failure;
  }
  return response.json() as Promise<T>;
}

async function saveChatRows(userId: string, input: {
  conversationId: string; title: string; utcDate: string; conversationCreatedAt: string; updatedAt: string;
  messages: Array<{ id: string; role: 'user' | 'assistant'; content: string; status: string; createdAt: string }>;
}) {
  await adminDb('chat_conversations?on_conflict=id', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: input.conversationId, user_id: userId, provenance: 'verified', title: input.title, utc_date: input.utcDate,
      created_at: input.conversationCreatedAt, updated_at: input.updatedAt }),
  });
  if (input.messages.length) await adminDb('chat_messages?on_conflict=id', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(input.messages.map((message) => ({ id: message.id, user_id: userId, provenance: 'verified',
      conversation_id: input.conversationId, role: message.role, content: message.content, status: message.status, created_at: message.createdAt }))),
  });
}

function providerError(error: unknown, timedOut: boolean): { code: string; message: string; status: number } {
  if (timedOut) return { code: 'TIMEOUT', message: 'The AI request timed out. Please try again.', status: 504 };
  const status = typeof error === 'object' && error !== null && 'status' in error ? Number(error.status) : NaN;
  if (status === 429) return { code: 'RATE_LIMIT', message: 'Gemini is busy or the API quota was reached. Please try again later.', status: 429 };
  if (status === 401 || status === 403) return { code: 'KEY_REJECTED', message: 'Gemini rejected the API key or its permissions. Check the key in .env.local.', status: 502 };
  if (status === 404) return { code: 'MODEL_UNAVAILABLE', message: 'The configured Gemini model is unavailable for this key. Set GEMINI_MODEL in .env.local.', status: 502 };
  if (status === 400) return { code: 'PROVIDER_REQUEST', message: 'Gemini could not process this request.', status: 502 };
  if (error instanceof TypeError) return { code: 'NETWORK_ERROR', message: 'The server could not reach Gemini. Check the network connection.', status: 502 };
  return { code: 'PROVIDER_ERROR', message: 'The AI service is unavailable. Please try again.', status: 502 };
}

export async function GET(request: Request) {
  if (!adminDbConfig().configured) return json(503, { code: 'QUOTA_UNAVAILABLE', message: 'Chat is unavailable until the secure account database is configured.' });
  let quotaResetAt: string | null = null;
  const session = await getVerifiedSession(request);
  if (!session) return json(401, { code: 'AUTH_REQUIRED', message: 'Sign in with a verified account to use AI chat.' });
  const rows = await adminDb<Array<{ reset_at: string }>>(
    `admin_chat_quota_resets?select=reset_at&user_id=eq.${session.userId}&utc_date=eq.${utcDate()}&order=reset_at.desc&limit=1`,
  ).catch(() => null);
  if (!rows) return json(503, { code: 'QUOTA_UNAVAILABLE', message: 'Chat quota is temporarily unavailable.' });
  quotaResetAt = rows[0]?.reset_at ?? null;
  return json(200, { utcDate: utcDate(), quotaResetAt, mode: 'server' });
}

export async function POST(request: Request) {
  if (!adminDbConfig().configured) return json(503, { code: 'QUOTA_UNAVAILABLE', message: 'Chat is unavailable until the secure account database is configured.' });
  const session = await getVerifiedSession(request);
  if (!session) return json(401, { code: 'AUTH_REQUIRED', message: 'Sign in with a verified account to use AI chat.' });
  const authenticatedUserId = session.userId;
  const block = await getUserOperationBlock(authenticatedUserId);
  if (block) return json(block === 'suspended' ? 403 : 503, { code: block === 'suspended' ? 'ACCOUNT_RESTRICTED' : 'MAINTENANCE', message: block === 'suspended' ? 'AI chat is unavailable while this account is restricted.' : 'AI EARN is under maintenance. Please check back soon.' });
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return json(503, { code: 'KEY_MISSING', message: 'GEMINI_API_KEY is not configured on the server.' });
  if (!request.headers.get('content-type')?.includes('application/json')) return json(415, { code: 'CONTENT_TYPE', message: 'Send JSON content.' });
  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (declaredLength > MAX_BODY_BYTES) return json(413, { code: 'TOO_LARGE', message: 'Chat request is too large.' });

  let parsedBody: unknown;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return json(413, { code: 'TOO_LARGE', message: 'Chat request is too large.' });
    parsedBody = JSON.parse(raw);
  } catch {
    return json(400, { code: 'MALFORMED', message: 'Chat request is not valid JSON.' });
  }
  const parsed = chatRequestSchema.safeParse(parsedBody);
  if (!parsed.success) return json(400, { code: 'VALIDATION', message: parsed.error.issues[0]?.message || 'Invalid chat request.' });
  const serverDay = utcDate();
  if (parsed.data.utcDate !== serverDay) return json(409, { code: 'DAY_CHANGED', utcDate: serverDay, message: 'A new UTC day has started. Please send your message again.' });

  if (authenticatedUserId) {
    try {
      const reservation = await chatRpc<{ state: string; claimed?: boolean }>('reserve_eligible_chat_request', {
        p_user_id: authenticatedUserId, p_chat_request_id: parsed.data.chatRequestId, p_utc_date: serverDay,
      });
      if (reservation.state === 'completed') return json(409, { code: 'CHAT_ALREADY_REWARDED', message: 'This chat request has already been completed.' });
      if (reservation.state === 'in_progress') return json(409, { code: 'CHAT_REQUEST_IN_PROGRESS', message: 'This chat request is already being answered. Wait a moment before trying again.' });
      if (reservation.state !== 'reserved' || reservation.claimed !== true) {
        // The RPC may have written a reservation but returned an older response
        // shape. This request will not reach the model, so release its quota
        // slot before reporting the configuration error.
        if (reservation.state === 'reserved') {
          await chatRpc('release_eligible_chat_request', {
            p_user_id: authenticatedUserId, p_chat_request_id: parsed.data.chatRequestId,
          }).catch((error) => {
            const releaseError = error as (Error & { databaseCode?: string }) | null;
            console.error('Failed chat reservation cleanup', {
              rpc: 'release_eligible_chat_request',
              databaseCode: releaseError?.databaseCode ?? 'unknown',
            });
          });
        }
        return json(503, {
          code: 'CHAT_RESERVATION_MIGRATION_REQUIRED',
          message: 'Chat reservations need an update. Apply migration 202610310003_chat_reservation_single_flight_fix.sql, then retry.',
        });
      }
    } catch (error) {
      const dailyLimit = error instanceof Error && /daily chat limit/i.test(error.message);
      const rpcError = error as (Error & { databaseCode?: string; rpcName?: string }) | null;
      const migrationMissing = rpcError?.databaseCode === 'PGRST202' || rpcError?.databaseCode === '42883' ||
        /reserve_eligible_chat_request.*(does not exist|could not find|schema cache)/i.test(rpcError?.message ?? '');
      console.error('Chat reward reservation failed', {
        rpc: rpcError?.rpcName ?? 'reserve_eligible_chat_request',
        databaseCode: rpcError?.databaseCode ?? 'unknown',
      });
      if (migrationMissing) return json(503, {
        code: 'CHAT_REWARD_MIGRATION_REQUIRED',
        message: 'The chat reward database update is missing. Apply the pending chat reward migrations, including 202610300011_authoritative_chat_diamond_minting.sql and 202610310003_chat_reservation_single_flight_fix.sql, then retry.',
      });
      return json(dailyLimit ? 429 : 503, {
        code: dailyLimit ? 'DAILY_CHAT_LIMIT' : 'QUOTA_UNAVAILABLE',
        message: dailyLimit ? 'Your daily chat allowance has been used.' : 'Chat rewards are temporarily unavailable. Please try again.',
      });
    }
  }

  const userMessage = parsed.data.messages.at(-1)!;
  try {
    await saveChatRows(authenticatedUserId, {
      conversationId: parsed.data.conversationId, title: parsed.data.conversationTitle, utcDate: serverDay,
      conversationCreatedAt: parsed.data.conversationCreatedAt, updatedAt: new Date().toISOString(),
      messages: [{ id: parsed.data.chatRequestId, role: 'user', content: userMessage.content, status: 'pending', createdAt: parsed.data.userMessageCreatedAt }],
    });
  } catch (error) {
    if (authenticatedUserId) await chatRpc('release_eligible_chat_request', { p_user_id: authenticatedUserId, p_chat_request_id: parsed.data.chatRequestId }).catch(() => {});
    const databaseError = error as (Error & { status?: number; databaseCode?: string; databaseDetails?: string; databaseHint?: string }) | null;
    console.error('Chat history write failed', {
      status: databaseError?.status ?? 'unknown', code: databaseError?.databaseCode ?? 'unknown',
    });
    const code = typeof databaseError?.databaseCode === 'string' && /^[A-Z0-9]{5}$/.test(databaseError.databaseCode)
      ? databaseError.databaseCode : 'unknown';
    const reference = `CHAT_HISTORY_UNAVAILABLE:${databaseError?.status ?? 'unknown'}:${code}`;
    return json(503, { code: 'CHAT_HISTORY_UNAVAILABLE', message: `Chat history could not be saved to your account. Reference: ${reference}` });
  }

  const abortController = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; abortController.abort(); }, REQUEST_TIMEOUT_MS);
  request.signal.addEventListener('abort', () => abortController.abort(), { once: true });
  const client = new GoogleGenAI({ apiKey: key });
  const contents = parsed.data.messages.slice(-16).map((message) => ({
    role: message.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: message.content }],
  }));

  let generator: AsyncGenerator<{ text?: string }>;
  try {
    generator = await client.models.generateContentStream({
      model: process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash-lite',
      contents,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        maxOutputTokens: 768,
        automaticContinuation: false,
        abortSignal: abortController.signal,
      },
    });
  } catch (error) {
    clearTimeout(timeout);
    if (authenticatedUserId) await chatRpc('release_eligible_chat_request', { p_user_id: authenticatedUserId, p_chat_request_id: parsed.data.chatRequestId }).catch(() => {});
    console.error('Gemini request failed', {
      name: error instanceof Error ? error.name : typeof error,
      status: typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined,
      causeCode: error instanceof Error && error.cause && typeof error.cause === 'object' && 'code' in error.cause ? error.cause.code : undefined,
    });
    const mapped = providerError(error, timedOut);
    return json(mapped.status, { code: mapped.code, message: mapped.message });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: string, payload: Record<string, unknown>) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`));
      let answer = '';
      let rewardCompleted = false;
      try {
        emit('meta', { utcDate: serverDay });
        for await (const chunk of generator) {
          if (abortController.signal.aborted) throw new Error('aborted');
          if (utcDate() !== serverDay) {
            abortController.abort();
            emit('day_changed', { utcDate: utcDate(), message: 'The UTC day changed while generating. Please resend in the new daily chat.' });
            return;
          }
          const text = chunk.text || '';
          if (!text) continue;
          answer += text;
          if (answer.length > MAX_OUTPUT_CHARS) throw new Error('output_limit');
          emit('chunk', { text });
        }
        if (utcDate() !== serverDay) {
          emit('day_changed', { utcDate: utcDate(), message: 'The UTC day changed while generating. Please resend in the new daily chat.' });
        } else if (!answer.trim()) {
          emit('error', { code: 'EMPTY_RESPONSE', message: 'Gemini returned an empty response. Please retry.' });
        } else {
          let diamondsCredited = 0;
          const completedAt = new Date().toISOString();
          diamondsCredited = Number(await chatRpc<string | number>('complete_eligible_chat_reward', {
            p_user_id: authenticatedUserId, p_chat_request_id: parsed.data.chatRequestId, p_completed_at: completedAt,
          }));
          rewardCompleted = true;
          let historySaved = false;
          try {
            await saveChatRows(authenticatedUserId, {
              conversationId: parsed.data.conversationId, title: parsed.data.conversationTitle, utcDate: serverDay,
              conversationCreatedAt: parsed.data.conversationCreatedAt, updatedAt: completedAt,
              messages: [
                { id: parsed.data.chatRequestId, role: 'user', content: userMessage.content, status: 'complete', createdAt: parsed.data.userMessageCreatedAt },
                { id: parsed.data.assistantMessageId, role: 'assistant', content: answer, status: 'complete', createdAt: completedAt },
              ],
            });
            historySaved = true;
          } catch (error) {
            const databaseError = error as (Error & { status?: number; databaseCode?: string; databaseDetails?: string; databaseHint?: string }) | null;
            console.error('Completed chat history write failed', {
              status: databaseError?.status ?? 'unknown', code: databaseError?.databaseCode ?? 'unknown',
            });
          }
          emit('done', { utcDate: serverDay, diamondsCredited, historySaved });
        }
      } catch (error) {
        if (!request.signal.aborted) {
          const mapped = providerError(error, timedOut);
          emit('error', { code: mapped.code, message: mapped.message });
        }
      } finally {
        if (authenticatedUserId && !rewardCompleted) {
          await chatRpc('release_eligible_chat_request', { p_user_id: authenticatedUserId, p_chat_request_id: parsed.data.chatRequestId }).catch(() => {});
        }
        clearTimeout(timeout);
        controller.close();
      }
    },
    cancel() { abortController.abort(); clearTimeout(timeout); },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' } });
}
