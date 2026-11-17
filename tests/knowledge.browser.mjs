// Loopback-only browser fixtures. All application and account API responses are intercepted.
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.KNOWLEDGE_BROWSER_MODULE || 'playwright');
const origin=process.env.KNOWLEDGE_TEST_ORIGIN || 'http://127.0.0.1:3107';
assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
const browser=await chromium.launch({headless:true});
const userId='11111111-1111-4111-8111-111111111111';
const entry={id:'22222222-2222-4222-8222-222222222222',slug:'about',title:'About AI EARN',category:'about',summary:'Eligible AI conversations can earn diamonds.',content:'Public platform content.',keywords:'platform',source:'/chat',status:'published',version:1,updated_at:new Date().toISOString(),created_by:userId,updated_by:userId,created_at:new Date().toISOString()};
const encode=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
const user={id:userId,email:'admin@example.test',email_confirmed_at:new Date().toISOString(),created_at:new Date().toISOString(),role:'authenticated',aud:'authenticated',user_metadata:{username:'test_admin'}};
const session={access_token:`${encode({alg:'HS256'})}.${encode({sub:userId,role:'authenticated',aal:'aal2',exp:Math.floor(Date.now()/1000)+3600})}.fixture`,refresh_token:'local-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
let checks=0;
try {
for(const width of [390,1280]) for(const dark of [false,true]) {
 const context=await browser.newContext({viewport:{width,height:1000}});
 await context.addInitScript(({session,dark})=>{localStorage.setItem('aiearn-supabase-session',JSON.stringify(session)); localStorage.setItem('aiearn-theme',dark?'dark':'light');}, {session,dark});
 let saves=[], releaseActions=[]; let releaseRevision='100';
 let released={release_id:'example-release',migration_version:'202611160099',state:'applied',last_synced_at:null,features:[{source_version:1,title:'Example feature',public:true,lifecycle:'planned',summary:'Approved public direction.'}],roadmap:null};
 await context.route('**/*',route=>{
  const request=route.request(), url=new URL(request.url());
  if(url.origin!==origin) {
   if(url.pathname.endsWith('/user')) return route.fulfill({json:user,headers:{'access-control-allow-origin':'*'}});
   return route.fulfill({json:[]});
  }
  if(!url.pathname.startsWith('/api/')) return route.continue();
  if(url.pathname==='/api/admin/access') return route.fulfill({json:{role:'super_admin',bootstrapAvailable:false,aal2:true}});
  if(url.pathname==='/api/admin/knowledge/releases') {
   if(request.method()==='POST') {const body=request.postDataJSON();releaseActions.push(body);released={...released,state:body.action==='rollback'?'rolled_back':'applied',last_synced_at:entry.updated_at};releaseRevision=String(Number(releaseRevision)+1);return route.fulfill({json:{state:body.action==='rollback'?'rolled_back':'synchronized'}});}
   return route.fulfill({json:{revision:releaseRevision,releases:[released],selected:url.searchParams.has('release')?released:null}});
  }
  if(url.pathname==='/api/admin/knowledge') {
   if(url.searchParams.has('history')) return route.fulfill({json:{history:[{id:1,changed_at:entry.updated_at,snapshot:entry}]}});
   if(request.method()==='POST') {const body=request.postDataJSON();saves.push(body);return route.fulfill({json:{entry:{...entry,...body.entry,version:2},flags:[]}});}
   return route.fulfill({json:{entries:[entry]}});
  }
  if(url.pathname==='/api/maintenance') return route.fulfill({json:{enabled:false}});
  if(url.pathname==='/api/chat/history') return route.fulfill({json:{conversations:[],messages:[],legacyImportComplete:true}});
  if(url.pathname==='/api/chat') return route.fulfill({json:{utcDate:new Date().toISOString().slice(0,10),quotaResetAt:null}});
  if(url.pathname==='/api/profile/settings') return route.fulfill({json:{profile:{username:'test_admin'},settings:{}}});
  return route.fulfill({json:{}});
 });
 const page=await context.newPage(); page.setDefaultTimeout(10000);
 await page.goto(origin+'/admin/knowledge');
 await page.getByRole('heading',{name:'AI Knowledge',exact:true}).first().waitFor();
 assert.equal(await page.evaluate(()=>document.documentElement.classList.contains('dark-mode')),dark);
 await page.getByLabel('Search title, slug or keywords',{exact:true}).fill('AI');
 await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/admin/knowledge'&&new URL(response.url()).searchParams.get('q')==='AI'),page.getByRole('button',{name:'Search',exact:true}).click()]);
 assert.equal(await page.getByRole('button',{name:'Next',exact:true}).isDisabled(),true);
 await page.getByRole('button',{name:'About AI EARN · published'}).click();
 assert.ok((await page.locator('pre').first().innerText()).includes(entry.summary));
 assert.equal(await page.getByRole('button',{name:'Publish',exact:true}).isDisabled(),true);
 await page.getByRole('checkbox').check();
 await page.getByRole('button',{name:'Publish',exact:true}).click();
 await page.getByRole('status').filter({hasText:'Knowledge entry saved'}).waitFor();
 assert.equal(saves.length,1); assert.equal(saves[0].expectedVersion,1); assert.equal(saves[0].confirmPublic,true);
 assert.equal('created_by' in saves[0].entry,false,'audit metadata is not submitted as editable content');
 await page.getByRole('button',{name:'View publication history'}).click();
 await page.locator('details summary').filter({hasText:'published · v1'}).waitFor();
 await page.getByLabel(/Approved public summary/).fill('api_key=live-secret');
 await page.getByRole('alert').filter({hasText:'Publication blocked'}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Publish',exact:true}).isDisabled(),true);
 await page.getByRole('button',{name:'Review releases with MFA'}).click();
 await page.getByRole('button',{name:'example-release · applied'}).click();
 assert.equal(await page.getByRole('button',{name:'Approve and synchronize'}).isDisabled(),true);
 await page.getByLabel(/I reviewed the metadata for public suitability/).check();
 await page.getByRole('button',{name:'Approve and synchronize'}).click();
 await page.getByRole('status').filter({hasText:'Release action completed'}).waitFor();
 assert.equal(releaseActions.length,1);assert.equal(releaseActions[0].expectedRevision,'100');assert.equal(releaseActions[0].confirmPublic,true);
 await page.getByLabel(/I reviewed the metadata for public suitability/).check();
 await page.getByRole('button',{name:'Roll back publication'}).click();
 await page.getByRole('button',{name:'example-release · rolled_back'}).waitFor();
 assert.equal(releaseActions.length,2);assert.equal(releaseActions[1].action,'rollback');assert.equal(releaseActions[1].expectedRevision,'101');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 checks++; console.log(`PASS admin editor ${width}px ${dark?'dark':'light'}`);
 await page.goto(origin+'/chat');
 await page.getByRole('heading',{name:'AI Chat',exact:true}).first().waitFor();
 assert.equal(await page.getByRole('heading',{name:'AI Knowledge',exact:true}).count(),0);
 checks++;console.log('PASS unchanged chat interface visible');
 await context.close();
}
console.log(`${checks} local browser checks passed with intercepted API fixtures.`);
} finally {await browser.close();}
