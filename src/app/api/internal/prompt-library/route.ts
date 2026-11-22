import { timingSafeEqual } from 'node:crypto';
import { revalidateTag } from 'next/cache';
import { adminRpc } from '@/lib/admin/auth';
import { generatePromptBatch } from '@/lib/prompts/generate';
import { generationEnabled, libraryEnabled, promptJson } from '@/lib/prompts/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 28;
export async function POST(request: Request) {
  if (!libraryEnabled()) return promptJson('NOT_FOUND',404);
  const secret = Buffer.from(process.env.PROMPT_LIBRARY_SCHEDULER_SECRET ?? '');
  const supplied = Buffer.from(request.headers.get('x-prompt-scheduler-secret') ?? '');
  if (secret.length<32 || secret.length!==supplied.length || !timingSafeEqual(secret,supplied)) return promptJson('FORBIDDEN',403);
  const body = await request.json().catch(()=>null);
  try {
    if (body?.action==='trending') {
      await adminRpc('prompt_library_refresh_trending',{});
      revalidateTag('prompt-library');
      return Response.json({ok:true});
    }
    if (body?.action!=='generate' || typeof body.day!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.day)) return promptJson('INVALID_JOB',400);
    if (!generationEnabled()) return Response.json({skipped:'deployment disabled'});
    return Response.json(await generatePromptBatch(body.day));
  } catch { return promptJson('JOB_FAILED',503); }
}
