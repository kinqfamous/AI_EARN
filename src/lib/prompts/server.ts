import 'server-only';
import { initialCategories, PROMPT_MAX_OFFSET, PROMPT_PAGE_SIZE, type PromptCatalog, type PromptCard } from './catalog';

export const libraryEnabled = () => process.env.PROMPT_LIBRARY_ENABLED === 'true';
export const generationEnabled = () => libraryEnabled() && process.env.PROMPT_LIBRARY_GENERATION_ENABLED === 'true';
export const promptPageSize = PROMPT_PAGE_SIZE;
export const promptMaxOffset = PROMPT_MAX_OFFSET;
export const categorySlug = /^[a-z][a-z0-9-]{0,60}$/;
export const promptSlug = /^[a-z0-9][a-z0-9-]{1,100}$/;
export const promptId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const emptyCatalog: PromptCatalog = {
  categories: initialCategories, items: [], picks: [], trending: [], announcement: null, page: 1, perPage: promptPageSize, hasNext: false,
};

async function publicRead<T>(name: 'prompt_library_catalog' | 'prompt_library_sitemap' | 'prompt_library_announcement', body: object): Promise<T> {
  const url = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
  const key = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)?.trim();
  if (!url || !key) throw Error('PROMPT_CATALOG_UNAVAILABLE');
  const response = await fetch(new URL('/rest/v1/rpc/'+name,url), {
    method: 'POST', headers: { 'Content-Type':'application/json', apikey:key,
      ...(key.startsWith('sb_publishable_') ? {} : { Authorization:`Bearer ${key}` }) },
    body: JSON.stringify(body), next: { revalidate: 60, tags: ['prompt-library'] }, signal: AbortSignal.timeout(4500),
  });
  if (!response.ok) throw Error('PROMPT_CATALOG_UNAVAILABLE');
  return response.json() as Promise<T>;
}
export function readCatalog(options: { query?: string; category?: string | null; slug?: string | null; offset?: number } = {}) {
  return publicRead<PromptCatalog>('prompt_library_catalog', {
    p_query: options.query ?? '', p_category: options.category ?? null, p_slug: options.slug ?? null, p_offset: options.offset ?? 0,
  });
}
export function readAnnouncement() {
  return publicRead<PromptCard | null>('prompt_library_announcement',{});
}
export function readPromptSitemap() {
  return publicRead<{ slug: string; updatedAt: string }[]>('prompt_library_sitemap', {});
}

export function promptJson(code: string, status: number, message?: string) {
  return Response.json({ code, message }, { status, headers: {
    'Cache-Control': 'private, no-store', 'Netlify-Vary': 'query',
  } });
}
export function promptFailure(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (message === 'PROMPT_LIMIT') return promptJson(message, 409);
  if (message === 'ACCOUNT_RESTRICTED') return promptJson(message, 403, 'Prompt access is unavailable for this account.');
  if (message === 'PROMPT_NOT_AVAILABLE' || message === 'INVALID_LAUNCH') return promptJson(message, 404, 'This prompt is no longer available.');
  if ((error as { databaseCode?: string } | null)?.databaseCode === '23505') return promptJson('DUPLICATE_PROMPT',409,'A matching prompt already exists.');
  if (message === 'ARCHIVE_INSTEAD') return promptJson(message,409,'Archive this prompt to preserve its history.');
  return promptJson('PROMPT_UNAVAILABLE',503,'The Prompt Library is temporarily unavailable.');
}
