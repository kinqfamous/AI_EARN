import 'server-only';
import { adminRpc, noStoreHeaders } from '@/lib/admin/auth';

import type { NewsletterTopic } from './newsletter-topics';
export { audienceLabels, newsletterTopics, parseTopics } from './newsletter-topics';
export const newsletterOrigin = (url: string) => new URL(url).origin;
export const newsletterToken = /^[A-Za-z0-9_-]{43}$/;
export const newsletterEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const newsletterJson = (data: unknown, status = 200) => Response.json(data, { status, headers: noStoreHeaders() });
/** Return a safe operational code for a missing newsletter RPC without exposing database details. */
export function newsletterRpcUnavailable(error: unknown, rpcNames: string[]) {
  if (!error || typeof error !== 'object') return false;
  const failure = error as { databaseCode?: unknown; message?: unknown };
  if (failure.databaseCode === '42883' || failure.databaseCode === 'PGRST202') {
    return rpcNames.some(name => typeof failure.message === 'string' && failure.message.includes(name));
  }
  return false;
}
export async function queueMarketingCampaign(options: {
  actor: string;
  topic: NewsletterTopic;
  subject: string;
  html: string;
  text: string;
  origin: string;
  scheduledAt?: string | null;
  articleId?: string | null;
  confirm?: boolean;
}) {
  return adminRpc<{ campaignId?: string; recipients?: number; scheduledAt?: string | null; status?: string; alreadyQueued?: boolean }>('newsletter_campaign', {
    p_actor: options.actor, p_topic: options.topic, p_subject: options.subject,
    p_html: options.html, p_text: options.text, p_origin: options.origin,
    p_scheduled_at: options.scheduledAt ?? null, p_article_id: options.articleId ?? null, p_confirm: options.confirm ?? false,
  });
}

export const escapeEmailHtml = (text: string) => text.replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? '');
