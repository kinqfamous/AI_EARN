import { adminDb, adminDbConfig, adminRpc, getVerifiedSession } from '@/lib/admin/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store, max-age=0' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const date = /^\d{4}-\d{2}-\d{2}$/;
const messageStatuses = new Set(['pending', 'streaming', 'complete', 'failed', 'stopped']);
type ConversationRow = { id: string; title: string; utc_date: string; created_at: string; updated_at: string; provenance?: 'verified' | 'unverified' };
type MessageRow = { id: string; conversation_id: string; role: 'user' | 'assistant'; content: string; status: string; created_at: string };

function iso(value: unknown): string | null {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

export async function GET(request: Request) {
  if (!adminDbConfig().configured) return Response.json({ code: 'DATABASE_NOT_CONFIGURED' }, { status: 503, headers });
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  let stage = 'retention_and_conversations';
  try {
    const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const [verifiedRows, legacyRows, importRows] = await Promise.all([
      adminDb<ConversationRow[]>(`chat_conversations?select=id,title,utc_date,created_at,updated_at,provenance&user_id=eq.${session.userId}&utc_date=gte.${cutoff}&order=updated_at.desc&limit=100`),
      adminDb<ConversationRow[]>(`legacy_chat_conversations?select=id,title,utc_date,created_at,updated_at&user_id=eq.${session.userId}&utc_date=gte.${cutoff}&order=updated_at.desc&limit=50`),
      adminDb<Array<{ user_id: string }>>(`legacy_chat_imports?select=user_id&user_id=eq.${session.userId}&limit=1`),
      adminDb(`chat_conversations?user_id=eq.${session.userId}&utc_date=lt.${cutoff}`, { method: 'DELETE' }),
      adminDb(`legacy_chat_conversations?user_id=eq.${session.userId}&utc_date=lt.${cutoff}`, { method: 'DELETE' }),
    ]);
    const verifiedIds = new Set(verifiedRows.map((row) => row.id));
    const rows = [
      ...verifiedRows.map((row) => ({ ...row, source: row.provenance ?? 'unverified' as const })),
      ...legacyRows.filter((row) => !verifiedIds.has(row.id)).map((row) => ({ ...row, source: 'legacy' as const })),
    ].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 100);
    const activeVerifiedIds = rows.filter((row) => row.source !== 'legacy').map((row) => row.id).filter((id) => uuid.test(id));
    const activeLegacyIds = rows.filter((row) => row.source === 'legacy').map((row) => row.id).filter((id) => uuid.test(id));
    stage = 'messages';
    const [verifiedMessages, legacyMessages] = await Promise.all([
      activeVerifiedIds.length ? adminDb<MessageRow[]>(`chat_messages?select=id,conversation_id,role,content,status,created_at&user_id=eq.${session.userId}&conversation_id=in.(${activeVerifiedIds.join(',')})&order=created_at.asc&limit=5000`) : Promise.resolve([]),
      activeLegacyIds.length ? adminDb<MessageRow[]>(`legacy_chat_messages?select=id,conversation_id,role,content,status,created_at&user_id=eq.${session.userId}&conversation_id=in.(${activeLegacyIds.join(',')})&order=created_at.asc&limit=300`) : Promise.resolve([]),
    ]);
    const messageRows = [...verifiedMessages, ...legacyMessages].sort((a, b) => a.created_at.localeCompare(b.created_at));
    return Response.json({
      conversations: rows.map((row) => ({ id: row.id, userId: session.userId, title: row.title, utcDate: row.utc_date, createdAt: row.created_at, updatedAt: row.updated_at, source: row.source })),
      messages: messageRows.map((row) => ({ id: row.id, conversationId: row.conversation_id, role: row.role, content: row.content,
        status: (row.status === 'pending' || row.status === 'streaming') && Date.now() - Date.parse(row.created_at) >= 5 * 60_000 ? 'failed' : row.status,
        createdAt: row.created_at })),
      legacyImportComplete: importRows.length > 0,
    }, { headers });
  } catch (error) {
    const failure = error as { databaseCode?: string; status?: number };
    console.error('[chat-history-read]', { stage, status: failure?.status ?? null,
      code: typeof failure?.databaseCode === 'string' && /^[A-Z0-9]{5,10}$/.test(failure.databaseCode) ? failure.databaseCode : 'READ_UNAVAILABLE' });
    return Response.json({ code: 'CHAT_HISTORY_UNAVAILABLE', message: 'Chat history could not be loaded. Apply the persistent chat history database migration.' }, { status: 503, headers });
  }
}

/** Import old browser history exactly once into separate, explicitly unverified tables. */
export async function POST(request: Request) {
  if (!adminDbConfig().configured) return Response.json({ code: 'DATABASE_NOT_CONFIGURED' }, { status: 503, headers });
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > 750_000) return Response.json({ code: 'HISTORY_TOO_LARGE' }, { status: 413, headers });
  let body: { mode?: unknown; conversations?: unknown; messages?: unknown };
  try { body = JSON.parse(raw) as typeof body; } catch { return Response.json({ code: 'INVALID_HISTORY' }, { status: 400, headers }); }
  if (body.mode !== 'legacy_import') return Response.json({ code: 'HISTORY_WRITE_FORBIDDEN' }, { status: 403, headers });
  if (!Array.isArray(body.conversations) || !Array.isArray(body.messages) || body.conversations.length > 50 || body.messages.length > 300) {
    return Response.json({ code: 'INVALID_HISTORY' }, { status: 400, headers });
  }
  const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  const conversations: Array<{ id: string; title: string; utcDate: string; createdAt: string; updatedAt: string }> = [];
  for (const candidate of body.conversations) {
    if (!candidate || typeof candidate !== 'object') return Response.json({ code: 'INVALID_HISTORY' }, { status: 400, headers });
    const item = candidate as Record<string, unknown>;
    const createdAt = iso(item.createdAt); const updatedAt = iso(item.updatedAt);
    if (typeof item.id !== 'string' || !uuid.test(item.id) || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 120 ||
        typeof item.utcDate !== 'string' || !date.test(item.utcDate) || item.utcDate < cutoff || item.utcDate > today || !createdAt || !updatedAt ||
        Date.parse(createdAt) > Date.now() + 300_000 || Date.parse(updatedAt) > Date.now() + 300_000) {
      return Response.json({ code: 'INVALID_HISTORY' }, { status: 400, headers });
    }
    conversations.push({ id: item.id, title: item.title.trim(), utcDate: item.utcDate, createdAt, updatedAt });
  }
  const conversationIds = new Set(conversations.map((item) => item.id));
  const messages: Array<{ id: string; conversationId: string; role: string; content: string; status: string; createdAt: string }> = [];
  for (const candidate of body.messages) {
    if (!candidate || typeof candidate !== 'object') return Response.json({ code: 'INVALID_HISTORY' }, { status: 400, headers });
    const item = candidate as Record<string, unknown>;
    const createdAt = iso(item.createdAt);
    if (typeof item.id !== 'string' || !uuid.test(item.id) || typeof item.conversationId !== 'string' || !uuid.test(item.conversationId) ||
        (!conversationIds.has(item.conversationId)) || (item.role !== 'user' && item.role !== 'assistant') ||
        typeof item.content !== 'string' || !item.content.trim() || item.content.length > 8000 ||
        typeof item.status !== 'string' || !messageStatuses.has(item.status) || !createdAt) {
      return Response.json({ code: 'INVALID_HISTORY' }, { status: 400, headers });
    }
    messages.push({ id: item.id, conversationId: item.conversationId, role: item.role, content: item.content,
      status: (item.status === 'pending' || item.status === 'streaming') && Date.now() - Date.parse(createdAt) >= 5 * 60_000 ? 'failed' : item.status, createdAt });
  }
  try {
    const imported = await adminRpc<boolean>('import_legacy_chat_history', {
      p_user_id: session.userId, p_conversations: conversations, p_messages: messages,
    });
    return Response.json({ imported: imported ? messages.length : 0, alreadyImported: !imported }, { headers });
  } catch {
    return Response.json({ code: 'HISTORY_IMPORT_UNAVAILABLE' }, { status: 503, headers });
  }
}

export async function DELETE(request: Request) {
  if (!adminDbConfig().configured) return Response.json({ code: 'DATABASE_NOT_CONFIGURED' }, { status: 503, headers });
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!uuid.test(id)) return Response.json({ code: 'INVALID_CONVERSATION' }, { status: 400, headers });
  const source = new URL(request.url).searchParams.get('source');
  if (!['legacy', 'verified', 'unverified'].includes(source ?? '')) return Response.json({ code: 'INVALID_CONVERSATION_SOURCE' }, { status: 400, headers });
  try {
    const table = source === 'legacy' ? 'legacy_chat_conversations' : 'chat_conversations';
    await adminDb(`${table}?id=eq.${id}&user_id=eq.${session.userId}`, { method: 'DELETE' });
    return Response.json({ deleted: true }, { headers });
  } catch { return Response.json({ code: 'CHAT_DELETE_UNAVAILABLE' }, { status: 503, headers }); }
}
