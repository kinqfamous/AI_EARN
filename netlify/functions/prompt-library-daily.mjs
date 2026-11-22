import { generationDay, runLibraryJob } from '../lib/prompt-library-job.mjs';
export const config = { schedule:'0 0 * * *' };
export default async function dailyPrompts(request, context) {
  if (process.env.PROMPT_LIBRARY_ENABLED!=='true' || process.env.PROMPT_LIBRARY_GENERATION_ENABLED!=='true') {
    console.info('[prompt-library-daily] skipped: feature or generation flag disabled');
    return new Response(null,{status:204});
  }
  try {
    const payload=await request.json();
    const day=generationDay(payload.next_run);
    console.info('[prompt-library-daily] invocation received', {day});
    const response=await runLibraryJob({action:'generate',day},context);
    console.info('[prompt-library-daily] completed', {day,status:response.status});
    return response;
  } catch (error) {
    console.error('[prompt-library-daily] failed', {error:error instanceof Error?error.name:'UnknownError'});
    throw error;
  }
}
