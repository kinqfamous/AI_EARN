import { getAccessToken } from '@/lib/supabase/auth';

const messages: Record<string, string> = {
  BLOG_INVALID_REQUEST: 'Review the supplied fields and try again.',
  BLOG_INVALID_ARTICLE: 'Review the marked article fields.',
  BLOG_SLUG_CONFLICT: 'This address is already assigned to an article.',
  BLOG_SLUG_TAKEN: 'This address is already assigned to an article.',
  BLOG_REVISION_CONFLICT: 'Someone saved a newer revision. Reopen the article before continuing.',
  BLOG_FUTURE_DATE_REQUIRED: 'Choose a future publication date and time.',
  BLOG_UNPUBLISH_BEFORE_SCHEDULE: 'Unpublish this article before scheduling it again.',
  BLOG_IMAGE_ALT_REQUIRED: 'Write alternative text for every image before publishing.',
  BLOG_INCOMPLETE_ARTICLE: 'Add a title, excerpt, author, cover with alternative text, category, and article content before publishing.',
  BLOG_MEDIA_IN_USE: 'Remove this image from all articles before deleting it.',
  BLOG_TAXONOMY_IN_USE: 'Archive this item or remove its article assignments before deleting it.',
  BLOG_FORBIDDEN: 'A super-administrator session is required.',
  MFA_REQUIRED: 'Complete multi-factor authentication and try again.',
};

export async function blogAdminRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getAccessToken();
  if (!token) throw new Error('Sign in again to continue.');
  const headers = new Headers(init.headers);
  headers.set('Authorization', 'Bearer ' + token);
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const response = await fetch(path, { ...init, headers, cache:'no-store', signal:init.signal ?? AbortSignal.timeout(15000) });
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => null) as {code?:string;fields?:string[]} | null;
  const code = body?.code;
  const fields = body?.fields?.filter(Boolean).join(', ');
  throw new Error((code && messages[code] || 'The blog request failed. Please try again.') + (fields ? ' Fields: ' + fields + '.' : code ? ' (' + code + ')' : ''));
}

export function writeBlog<T>(payload: object) {
  return blogAdminRequest<T>('/api/admin/blog', {method:'POST', body:JSON.stringify(payload)});
}

export type BlogMedia = {id:string;url:string;width:number;height:number};
export async function uploadBlogImage(file: File) {
  const body = new FormData();
  body.set('file', file);
  return blogAdminRequest<BlogMedia>('/api/admin/blog/media', {method:'POST',body});
}
