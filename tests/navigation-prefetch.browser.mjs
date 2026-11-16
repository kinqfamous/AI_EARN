import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {browser,setup,origin} from './helpers/campaign-browser.mjs';
try{
 const t=await setup(1280,false,null),requests=[];
 t.page.on('request',r=>{const h=r.headers(),u=new URL(r.url());if(u.origin===origin&&(h['next-router-prefetch']||h.purpose==='prefetch'||h['sec-purpose']?.includes('prefetch')))requests.push(u.pathname);});
 await t.page.goto(origin+'/dashboard');await t.page.waitForTimeout(2000);
 for(const path of ['/withdraw','/rewards','/referrals','/leaderboard','/settings'])assert.ok(!requests.includes(path),'no unused SSR prefetch for '+path);
 assert.ok(requests.includes('/chat'),'frequent chat route still prefetched');
 const result={environment:'local production build, fixture session',observationMs:2000,automaticPrefetchRequests:requests.length,paths:requests,change:'Only five less frequent destinations deferred; common routes retain prefetch'};
 await writeFile('docs/netlify-compute-evidence/prefetch-after.json',JSON.stringify(result,null,2)+'\n');console.log(result);await t.context.close();
}finally{await browser.close();}
