import { adminRpc, getVerifiedSession, noStoreHeaders } from '@/lib/admin/auth';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';
import { categorySlug, libraryEnabled, promptFailure, promptId, promptJson, promptMaxOffset, promptPageSize, readCatalog, readAnnouncement } from '@/lib/prompts/server';

export const dynamic = 'force-dynamic';
const publicCatalogHeaders = { 'Cache-Control': 'public, max-age=0, s-maxage=60', 'Netlify-Vary': 'query' };
const privatePromptHeaders = { ...noStoreHeaders(), 'Netlify-Vary': 'query' };

export async function GET(request: Request) {
  if (!libraryEnabled()) return promptJson('NOT_FOUND',404);
  const query = new URL(request.url).searchParams;
  try {
    if (query.has('account') || query.has('launch')) {
      const session = await getVerifiedSession(request);
      if (!session) return promptJson('AUTH_REQUIRED',401);
      if (query.has('launch')) {
        const token = query.get('launch')!;
        if (!promptId.test(token)) return promptJson('INVALID_LAUNCH',400);
        const result = await adminRpc('prompt_library_launch',{ p_user:session.userId,p_token:token });
        return result ? Response.json(result,{headers:privatePromptHeaders}) : promptJson('INVALID_LAUNCH',404,'This prompt launch has expired.');
      }
      return Response.json(await adminRpc('prompt_library_account',{p_user:session.userId}),{headers:privatePromptHeaders});
    }
    if (query.has('announcement')) {
      return Response.json({announcement:await readAnnouncement()},{headers:publicCatalogHeaders});
    }
    const category = query.get('category');
    const offset = Number(query.get('offset') ?? 0);
    if ((category && !categorySlug.test(category)) || !Number.isInteger(offset) || offset < 0
      || offset > promptMaxOffset || offset % promptPageSize !== 0) {
      return promptJson('INVALID_FILTER',400);
    }
    const catalog = await readCatalog({ category,offset,query:(query.get('q')??'').slice(0,120) });
    return Response.json(catalog, {headers:publicCatalogHeaders});
  } catch (error) { return promptFailure(error); }
}

export async function POST(request: Request) {
  if (!libraryEnabled()) return promptJson('NOT_FOUND',404);
  if (!isAllowedMutationOrigin(request)) return promptJson('INVALID_ORIGIN',403);
  const session = await getVerifiedSession(request);
  if (!session) return promptJson('AUTH_REQUIRED',401);
  const data = await request.json().catch(()=>null);
  if (!data || typeof data.id!=='string' || !promptId.test(data.id)
    || !['open','preview','launch','save','remove'].includes(data.action)
    || (data.action==='launch' && (typeof data.token!=='string' || !promptId.test(data.token)))) {
    return promptJson('INVALID_ACTION',400);
  }
  try {
    return Response.json(await adminRpc('prompt_library_action',{
      p_user:session.userId,p_prompt:data.id,p_action:data.action,p_token:data.action==='launch'?data.token:null,
    }),{headers:privatePromptHeaders});
  } catch (error) { return promptFailure(error); }
}
