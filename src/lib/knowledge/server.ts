import 'server-only';
import { readPublishedRoadmap } from '@/lib/roadmap/published-server';
import { roadmapReference } from '@/lib/roadmap/published';
import { GET as publicPlans } from '@/app/api/plans/route';
import { buildKnowledgeContext, routeKnowledge, type PublicArticle, type Topic } from './core';

const cache = new Map<string, { revision: string; entries: PublicArticle[] }>();
// Never use service credentials to retrieve knowledge. Even a malicious question has
// only this fixed public RPC surface and cannot choose a URL, relation or projection.
async function publicRpc<T>(name: 'public_ai_knowledge' | 'public_ai_withdrawal_settings', args: object, signal?: AbortSignal): Promise<T> {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/$/, '');
  const key = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (!url || !key) throw new Error('PUBLIC_KNOWLEDGE_UNAVAILABLE');
  const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { apikey: key, ...(key.startsWith('sb_publishable_') ? {} : { Authorization: `Bearer ${key}` }), 'Content-Type': 'application/json' },
    body: JSON.stringify(args), cache: 'no-store', signal: signal ?? AbortSignal.timeout(1500),
  });
  if (!response.ok) throw new Error('PUBLIC_KNOWLEDGE_UNAVAILABLE');
  // Both RPCs return small, explicitly projected responses.
  const raw = await response.text();
  if (raw.length > 12000) throw new Error('PUBLIC_KNOWLEDGE_TOO_LARGE');
  return JSON.parse(raw) as T;
}
async function dynamicFacts(topics: Topic[], signal: AbortSignal, question: string): Promise<string> {
  if (topics.includes('roadmap')) {
    const result = await readPublishedRoadmap(signal);
    return result.document ? roadmapReference(result.document, question) : 'The current public roadmap could not be verified. Check /roadmap; do not invent feature status, launch dates or token details.';
  }
  if (topics.includes('plans') || topics.includes('referrals')) {
    // Reuse the exact existing public policy resolution (including activation and expiry clock).
    // Call locally: no self-HTTP request or additional Netlify invocation.
    const response = await publicPlans(new Request('http://internal.invalid/api/plans', { signal }));
    if (!response.ok) return 'Current plan data unavailable; check /premium and /referrals for current prices and limits.';
    const data = await response.json();
    if (!Array.isArray(data.plans)) return '';
    const plans = data.plans.filter((p: { enabled?: boolean }) => p.enabled === true).slice(0, 6).map((p: Record<string, unknown>) => {
      const price = Number(p.monthlyPriceUsdc), chats = Number(p.maxChatsPerUtcDay), cap = Number(p.monthlyDiamondCap);
      const daily = p.totalDiamondsPerUtcDay === undefined ? chats * Number(p.diamondsPerEligibleChat) : Number(p.totalDiamondsPerUtcDay);
      if (![price, chats, daily, cap].every(n => Number.isSafeInteger(n) && n >= 0)) return '';
      const limit = p.referralLimit === null ? 'unlimited' : Number.isSafeInteger(p.referralLimit) ? String(p.referralLimit) : 'check /referrals';
      return `${String(p.id)}: ${price} USDC/30 days; ${chats} chats/day; up to ${daily} diamonds/day; 30-day cap ${cap}; referral limit ${limit}.`;
    }).filter(Boolean);
    return `Current public plan snapshot (only listed tiers are currently enabled; do not recommend omitted tiers; individual plan totals; do not add these totals across concurrent paid plans because Free may be shared; final eligibility and caps apply; promotional quotes can differ):\n${plans.join('\n')}`;
  }
  if (topics.includes('withdrawals')) {
    const row = await publicRpc<Record<string, unknown>>('public_ai_withdrawal_settings', {}, signal);
    const values = ['diamondsPerUsdc','feeBps','minimumDiamonds','dailyMaximumDiamonds','processingNoticeHours'].map(k => Number(row?.[k]));
    if (!values.every(n => Number.isSafeInteger(n) && n >= 0) || values[0] <= 0) return '';
    return `Current public withdrawal settings: ${values[0]} diamonds per USDC; fee ${values[1] / 100}%; minimum ${values[2]} diamonds; daily maximum ${values[3]} diamonds; processing notice ${values[4]} hours. Check /withdraw for your current quote, eligibility and availability; these settings do not confirm withdrawals are enabled.`;
  }
  return '';
}
export async function knowledgeForChat(messages: ReadonlyArray<{ role: string; content: string }>) {
  const topics = routeKnowledge(messages);
  const started = Date.now();
  if (!topics.length) return { context: '', topics, chars: 0, estimatedTokens: 0, durationMs: 0, cacheHit: false, status: 'skipped' };
  try {
    const signal = AbortSignal.timeout(2000);
    const query = (messages.at(-1)?.content ?? '').slice(0, 500).toLowerCase();
    const signature = `${topics.join(',')}|${query}`;
    const cached = cache.get(signature);
    const result = await publicRpc<{ revision: string; unchanged?: boolean; entries?: PublicArticle[] }>('public_ai_knowledge', { p_topics: topics, p_revision: cached?.revision ?? null, p_query: query }, signal);
    if (result.unchanged && !cached) throw new Error('INVALID_REVISION');
    const entries = result.unchanged ? cached!.entries : result.entries;
    if (!Array.isArray(entries)) throw new Error('INVALID_KNOWLEDGE');
    if (!result.unchanged) {
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(signature, { revision: result.revision, entries });
    }
    // A dynamic-source failure never discards stable public facts or aborts chat rewards.
    const dynamic = await dynamicFacts(topics, signal, query).catch(() => 'Current public settings could not be verified. Check /premium, /referrals or /withdraw for current values.');
    const foundContext = buildKnowledgeContext(topics.includes('roadmap') ? entries.filter(e => e.slug !== 'roadmap') : entries, dynamic);
    const context = foundContext || 'No approved public AI EARN reference was found for this question. Say that the information is not verified and direct users to the corresponding platform section. Missing information is not evidence that an official account, email or feature does not exist. Do not invent platform facts or current availability.';
    return { context, topics, chars: context.length, estimatedTokens: Math.ceil(context.length / 4), durationMs: Date.now() - started, cacheHit: Boolean(result.unchanged), status: foundContext ? 'ok' : 'missing' };
  } catch {
    const context = 'AI EARN public reference lookup is unavailable. Do not invent platform facts or current values. An unavailable lookup is not evidence that an official account, email or feature does not exist. Direct users to the corresponding platform section to verify public information. You cannot access private records, issue diamonds or perform administrative actions.';
    return { context, topics, chars: context.length, estimatedTokens: Math.ceil(context.length / 4), durationMs: Date.now() - started, cacheHit: false, status: 'unavailable' };
  }
}
