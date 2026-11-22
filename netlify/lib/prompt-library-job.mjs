export function generationDay(nextRun) {
  const next = new Date(typeof nextRun === 'string' ? nextRun : NaN);
  if (Number.isNaN(next.getTime()) || next.toISOString().slice(11) !== '00:00:00.000Z') throw Error('Invalid UTC schedule');
  const day = new Date(next.getTime()-86400000);
  if (day.getTime()>Date.now() || Date.now()-day.getTime()>8*86400000) throw Error('Schedule outside supported recovery window');
  return day.toISOString().slice(0,10);
}

export async function runLibraryJob(body, context) {
  const origin = process.env.PROMPT_LIBRARY_ORIGIN;
  const secret = process.env.PROMPT_LIBRARY_SCHEDULER_SECRET;
  if (!origin || !secret || secret.length<32) throw Error('Prompt Library schedule configuration required');
  const site = new URL(context.site.url);
  const target = new URL(origin);
  if (target.origin!==site.origin || target.pathname!=='/' || target.protocol!=='https:') throw Error('Prompt Library schedule must target its own published site');
  const response = await fetch(new URL('/api/internal/prompt-library',target),{
    method:'POST',headers:{'Content-Type':'application/json',Origin:target.origin,'X-Prompt-Scheduler-Secret':secret},
    redirect:'error',body:JSON.stringify(body),signal:AbortSignal.timeout(27000),
  });
  if (!response.ok) {
    console.error('[prompt-library-job] internal request failed', {status:response.status});
    throw Error(`Prompt Library job failed with HTTP ${response.status}`);
  }
  const result=await response.json();
  if (result.state==='failed') {
    console.error('[prompt-library-job] batch reported failure', {day:body.day});
    throw Error('Prompt Library batch failed validation. Review batch history.');
  }
  console.info('[prompt-library-job] batch result', {day:body.day,state:result.state??'unknown',skipped:Boolean(result.skipped)});
  return Response.json(result);
}
