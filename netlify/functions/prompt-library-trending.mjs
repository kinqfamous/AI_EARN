import { runLibraryJob } from '../lib/prompt-library-job.mjs';
export const config = { schedule:'15 * * * *' };
export default async function updateTrending(_request,context) {
  if (process.env.PROMPT_LIBRARY_ENABLED!=='true') return new Response(null,{status:204});
  return runLibraryJob({action:'trending'},context);
}
