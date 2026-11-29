import { adminRpc } from '@/lib/admin/auth';
import { readBlogBytes } from '@/lib/blog/admin';
import { allowEmailAction, hashEmailActionToken } from '@/lib/email/action-security';
import { audienceLabels, newsletterToken, newsletterTopics, parseTopics } from '@/lib/email/newsletter';
import { emailPreferencePage } from '@/lib/email/newsletter-page';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const dynamic = 'force-dynamic';
const page = (content: string, status = 200) => emailPreferencePage('Manage newsletter preferences', content, status);
const invalid = () => page('<p>This preference link is invalid.</p>', 400);
const error = () => page('<p>Preferences are temporarily unavailable. Please try again later.</p>', 503);
const rateLimited = () => page('<p>Too many attempts. Please try again later.</p>', 429);
const readToken = (request: Request) => new URL(request.url).searchParams.get('t') ?? '';
function manage(token: string, topics: string[], saved = false) {
  if (!topics.length) return page('<p>You are unsubscribed from AI EARN marketing emails.</p>');
  return page(`<p>${saved ? 'Your email preferences were saved.' : 'Choose the marketing emails you want to receive.'}</p><form method="post" action="/api/newsletter/preferences?t=${token}">${newsletterTopics.map(topic => `<label><input type="checkbox" name="topic" value="${topic}" ${topics.includes(topic) ? 'checked' : ''}> ${audienceLabels[topic]}</label>`).join('')}<input type="hidden" name="token" value="${token}"><button name="action" value="save">Save preferences</button><button name="action" value="unsubscribe">Unsubscribe from all</button></form>`);
}

export async function GET(request: Request) {
  const token = readToken(request);
  if (!newsletterToken.test(token)) return invalid();
  try {
    if (!await allowEmailAction(request)) return rateLimited();
    const state = await adminRpc<{ topics: string[] } | null>('newsletter_email_preferences', { p_token_hash: hashEmailActionToken(token), p_action: 'preview' });
    return state ? manage(token, state.topics) : invalid();
  } catch { return error(); }
}

export async function POST(request: Request) {
  const token = readToken(request);
  if (!newsletterToken.test(token)) return invalid();
  let form: FormData;
  try {
    const bytes = await readBlogBytes(request, 2048);
    const type = request.headers.get('content-type') || 'application/x-www-form-urlencoded';
    form = await new Response(new Uint8Array(bytes), { headers: { 'Content-Type': type } }).formData();
  } catch { return invalid(); }
  const oneClick = form.get('List-Unsubscribe') === 'One-Click';
  if (!oneClick && (!isAllowedMutationOrigin(request) || form.get('token') !== token)) return invalid();
  const action = oneClick ? 'unsubscribe' : form.get('action');
  const topics = parseTopics(form.getAll('topic'));
  if (!topics || (action !== 'unsubscribe' && action !== 'save')) return invalid();
  try {
    if (!await allowEmailAction(request)) return rateLimited();
    const state = await adminRpc<{ topics: string[] } | null>('newsletter_email_preferences', {
      p_token_hash: hashEmailActionToken(token), p_action: action, p_topics: topics,
    });
    return state ? manage(token, state.topics, true) : invalid();
  } catch { return error(); }
}
