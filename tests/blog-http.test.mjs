import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, get as httpGet } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import sharp from 'sharp';

const enabled = process.env.BLOG_HTTP_TEST === '1';
const port = 3163;
const origin = 'http://127.0.0.1:' + port;
const fixtureOrigin = 'http://127.0.0.1:3164';
const id = '11111111-1111-4111-8111-111111111111';
const categoryId = '22222222-2222-4222-8222-222222222222';
const mediaId = '33333333-3333-4333-8333-333333333333';
const draftMediaId = '44444444-4444-4444-8444-444444444444';
const category = {id:categoryId,slug:'education',name:'Education',description:'Ideas for learning.',archived:false,articleCount:2};
const article = {
  id,slug:'learning-example',title:'Learning & practice',excerpt:'A short example for the public blog test.',
  author:'Example Author',coverId:mediaId,coverAlt:'An example of a study desk',coverWidth:1200,coverHeight:630,
  categoryId,category,tagIds:[],tags:[],publicationAt:'2026-08-03T00:00:00Z',updatedAt:'2026-08-03T00:00:00Z',
  readingTime:1,likes:true,comments:true,likeCount:2,commentCount:0,featured:true,
  seoTitle:'Learning and practice | AI EARN Blog',metaDescription:'Learn by example.',socialImageId:null,
  content:{type:'doc',content:[
    {type:'heading',attrs:{level:2},content:[{type:'text',text:'Start with a question'}]},
    {type:'paragraph',content:[{type:'text',text:'The full article body is in the initial HTML.'}]},
    {type:'heading',attrs:{level:2},content:[{type:'text',text:'Record the answer'}]},
    {type:'heading',attrs:{level:2},content:[{type:'text',text:'Try the idea'}]},
  ]},
};
const articleInput = Object.fromEntries(Object.entries(article).filter(([key])=>[
  'title','slug','excerpt','coverId','coverAlt','author','categoryId','tagIds','content','featured','likes','comments','seoTitle','metaDescription','socialImageId',
].includes(key)));
const list = {articles:[article],featured:article,categories:[category],total:13};
const engagement={commentsPage:[],comments:0,pending:[],hasMore:false,likes:2,liked:false,likesEnabled:true,commentsEnabled:true};

test('blog routes, SEO, navigation and editor work through a production Next server', {skip:!enabled,timeout:90000}, async () => {
  const calls=[];
  const cover=await sharp({create:{width:1200,height:630,channels:3,background:'#ffc400'}}).webp().toBuffer();
  const fixture=createServer(async (request,response)=>{
    const url=new URL(request.url,fixtureOrigin);
    if(url.pathname.startsWith('/storage/v1/object/')&&url.pathname.includes(mediaId)){
      response.writeHead(200,{'Content-Type':'image/webp'});response.end(cover);return;
    }
    let raw='';
    for await (const chunk of request) raw+=chunk;
    const body=raw?JSON.parse(raw):{};
    calls.push(url.pathname);
    const rpc=url.pathname.split('/').pop();
    let value=null;
    if (rpc==='blog_slug_redirect') value=body.p_slug==='old-learning-example'?'learning-example':null;
    if (rpc==='blog_public_list') value=body.p_page===2?{...list,featured:null}:list;
    if (rpc==='blog_public_article') value=body.p_slug===article.slug?{article,related:[]}:{article:null,related:[]};
    if (rpc==='blog_public_manifest') value={articles:[{slug:article.slug,updatedAt:article.updatedAt}],categories:[{slug:category.slug,updatedAt:article.updatedAt}]};
    if (rpc==='prompt_library_catalog') value={categories:[],items:[],picks:[],trending:[],announcement:null,page:1,perPage:12,hasNext:false};
    if (rpc==='prompt_library_sitemap') value=[];
    if (rpc==='blog_media_public') value=body.p_id===mediaId?{id:mediaId,width:1200,height:630,mime:'image/webp',state:'ready'}:null;
    if (url.pathname==='/auth/v1/user') { response.writeHead(401);response.end('{}');return; }
    response.writeHead(200,{'Content-Type':'application/json'});response.end(JSON.stringify(value));
  });
  fixture.listen(3164,'127.0.0.1');
  await once(fixture,'listening');
  const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{
    env:{...process.env,CONTEXT:'production',NEXT_TELEMETRY_DISABLED:'1',SUPABASE_URL:fixtureOrigin,NEXT_PUBLIC_SUPABASE_URL:fixtureOrigin,
      NEXT_PUBLIC_SUPABASE_ANON_KEY:'blog-fixture-anon',SUPABASE_SERVICE_ROLE_KEY:'blog-fixture-service',NEXT_PUBLIC_APP_URL:origin,PROMPT_LIBRARY_ENABLED:'true'},
    stdio:['ignore','pipe','pipe'],
  });
  let log='';
  for(const stream of [child.stdout,child.stderr]) stream.on('data',chunk=>{log=(log+chunk).slice(-7000);});
  try{
    let ready=false;
    for(let attempt=0;attempt<80;attempt++){
      if(child.exitCode!==null)break;
      try {await fetch(origin+'/robots.txt',{signal:AbortSignal.timeout(1000)});ready=true;break;}catch{await delay(250);}
    }
    assert.ok(ready,log);
    const get=path=>fetch(origin+path,{redirect:'manual',signal:AbortSignal.timeout(16000)});
    const home=await get('/');
    assert.equal(home.status,200);
    const homeHtml=await home.text();
    assert.match(homeHtml, /<title>AI EARN – Chat with AI, Earn Rewards &amp; Redeem USDC<\/title>/);
    assert.match(homeHtml, /<h1>Chat with AI\. <span>Earn Rewards\.<\/span><\/h1>/);
    assert.match(homeHtml, /name="description" content="Chat with AI and earn rewards with AI EARN\. Explore daily AI prompts, career tools, and digital rewards redeemable for USDC on Solana\."/);
    assert.match(homeHtml, /rel="canonical" href="https:\/\/aiearn\.chat\/?"/);
    assert.match(homeHtml, /property="og:title" content="AI EARN – Chat with AI, Earn Rewards &amp; Redeem USDC"/);
    assert.match(homeHtml, /name="twitter:title" content="AI EARN – Chat with AI, Earn Rewards &amp; Redeem USDC"/);
    assert.equal(home.headers.get('x-robots-tag'),null);
    const graph=JSON.parse(homeHtml.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1])['@graph'];
    assert.deepEqual(graph.map(item=>item['@type']),['Organization','WebSite','SoftwareApplication','FAQPage']);
    assert.match(graph[0].description,/Chat-to-Earn is its first product, and Diamonds are the in-app reward unit/);
    assert.equal(graph[2].publisher['@id'],graph[0]['@id']);
    assert.ok(graph[3].mainEntity.every(item=>homeHtml.includes(item.name)));
    const alias=await new Promise((resolve,reject)=>{
      httpGet(origin+'/',{headers:{Host:'testing--aiearnchat.netlify.app'},signal:AbortSignal.timeout(16000)},async response=>{
        let body='';
        try {
          for await (const chunk of response.setEncoding('utf8')) body+=chunk;
          resolve({headers:response.headers,body});
        } catch (error) { reject(error); }
      }).on('error',reject);
    });
    assert.equal(alias.headers['x-robots-tag'],'noindex, nofollow');
    assert.doesNotMatch(alias.body, /name="robots" content="index, follow"/);
    const robots=await (await get('/robots.txt')).text();
    assert.match(robots,/Disallow: \/admin/);
    assert.match(robots,/Sitemap: https:\/\/aiearn\.chat\/sitemap\.xml/);
    const image=await get('/opengraph-image');
    assert.equal(image.status,200);
    assert.match(image.headers.get('content-type'),/^image\/png/);
    const {width,height}=await sharp(Buffer.from(await image.arrayBuffer())).metadata();
    assert.deepEqual([width,height],[1200,630]);
    for (const [path,title] of [
      ['/roadmap','AI EARN Roadmap | Building an AI-Powered Rewards Ecosystem'],
      ['/careers','AI EARN Careers – AI CV Builder &amp; Personalized Job Finder'],
      ['/prompts','Prompt Library | AI EARN'],
      ['/privacy-policy','Privacy Policy | AI EARN'],
      ['/terms-of-service','Terms of Service | AI EARN'],
    ]) {
      const response=await get(path);
      assert.equal(response.status,200,path);
      assert.equal(response.headers.get('x-robots-tag'),null,path);
      const html=await response.text();
      assert.ok(html.includes('<title>'+title+'</title>'),path);
      assert.ok(html.includes('rel="canonical" href="https://aiearn.chat'+path+'"'),path);
    }
    assert.match(homeHtml,/href="\/blog"/);
    assert.match(homeHtml,/Stay updated with AI EARN/i);
    assert.ok(!calls.some(path=>path.includes('blog_public_list')));
    const catalog=await get('/blog');
    assert.equal(catalog.status,200);
    const catalogHtml=await catalog.text();
    assert.match(catalogHtml,/<h1[^>]*>AI EARN Blog<\/h1>/);
    assert.match(catalogHtml,/href="\/blog\/learning-example"/);
    assert.match(catalogHtml,/href="\/blog\?page=2"/);
    assert.match(catalogHtml,/type="application\/rss\+xml"/);
    const entry=await get('/blog/learning-example');
    assert.equal(entry.status,200);
    const articleHtml=await entry.text();
    assert.match(articleHtml,/<p>The full article body is in the initial HTML\.<\/p>/);
    assert.match(articleHtml,/<h1>Learning &amp; practice<\/h1>/);
    assert.match(articleHtml,/rel="canonical" href="https:\/\/aiearn.chat\/blog\/learning-example"/);
    assert.match(articleHtml,/"@type":"BlogPosting"/);
    assert.match(articleHtml,/An example of a study desk/);
    assert.match(articleHtml,/In this article/);
    assert.match(await (await get('/blog?q=example')).text(),/content="noindex, follow"/);
    assert.match(await (await get('/blog?page=99')).text(),/content="noindex, follow"/);
    assert.match(await (await get('/blog/learning-example?tracking=1')).text(),/content="noindex, follow"/);
    assert.equal((await get('/blog/missing')).status,404);
    assert.equal((await get('/blog/future-fixture')).status,404);
    assert.equal((await get('/blog/media/'+draftMediaId)).status,404);
    const media=await get('/blog/media/'+mediaId+'?w=480');
    assert.equal(media.status,200);
    assert.equal((await sharp(Buffer.from(await media.arrayBuffer())).metadata()).width,480);
    const permanent=await get('/blog/old-learning-example');
    assert.equal(permanent.status,301);
    assert.equal(new URL(permanent.headers.get('location')).pathname,'/blog/learning-example');
    const rss=await get('/blog/rss.xml');
    assert.match(rss.headers.get('content-type'),/application\/rss\+xml/);
    assert.match(await rss.text(),/<title>Learning &amp; practice<\/title>/);
    const sitemap=await get('/sitemap.xml');
    const paths=await sitemap.text();
    assert.match(paths,/<loc>https:\/\/aiearn.chat\/blog\/learning-example<\/loc>/);
    assert.match(paths,/<loc>https:\/\/aiearn.chat\/blog\/category\/education<\/loc>/);
    assert.doesNotMatch(paths,/old-learning|future-fixture/);
    const secretLink=await get('/api/newsletter/preferences');
    assert.equal(secretLink.headers.get('referrer-policy'),'no-referrer');
    const admin=await get('/api/admin/blog');
    assert.equal(admin.status,403);
    if(process.env.BLOG_PLAYWRIGHT_MODULE) await browserCheck();
  }finally{
    child.kill('SIGTERM');
    fixture.closeAllConnections();
    fixture.close();
    await Promise.race([once(child,'exit').catch(()=>{}),delay(3500)]);
  }
});

async function browserCheck(){
  const {chromium}=await import(process.env.BLOG_PLAYWRIGHT_MODULE);
  const browser=await chromium.launch({headless:true});
  try{
    for(const [width,dark] of [[320,true],[1320,false]]){
      const context=await browser.newContext({viewport:{width,height:900}});
      const page=await context.newPage();
      page.setDefaultTimeout(12000);
      const errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      page.on('response',response=>{if(response.status()>=400&&new URL(response.url()).pathname.startsWith('/blog/'))errors.push(response.status()+' '+response.url());});
      await context.addInitScript(value=>localStorage.setItem('aiearn-theme',value?'dark':'light'),dark);
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        return url.origin!==origin?route.abort():url.pathname==='/api/blog/engagement'?route.fulfill({json:engagement}):route.continue();
      });
      await page.goto(origin+'/');
      const headline=page.getByRole('heading',{name:'Chat with AI. Earn Rewards.',exact:true});
      await headline.waitFor();
      assert.ok(await headline.evaluate(element=>{
        const bounds=element.getBoundingClientRect();
        return element.scrollWidth<=element.clientWidth+1 && bounds.left>=0 && bounds.right<=innerWidth+1;
      }));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      const nav=page.getByRole('link',{name:'Blog',exact:true}).first();
      await nav.waitFor({state:'visible'});
      await nav.click();
      await page.getByRole('heading',{name:'AI EARN Blog',exact:true}).waitFor();
      await page.getByRole('link',{name:'Learning & practice',exact:true}).first().click();
      await page.getByRole('heading',{name:'Learning & practice',level:1}).waitFor().catch(async error=>{
        throw new Error(`Article navigation reached ${page.url()} with headings ${await page.locator('h1').allTextContents()} and errors ${errors.join(' | ')}`,{cause:error});
      });
      assert.equal(await page.evaluate(()=>document.documentElement.classList.contains('dark-mode')),dark);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await page.getByRole('button',{name:'Like 2',exact:true}).click();
      await page.getByText(/to like this article\./).waitFor();
      await context.close();
    }
    await checkEditor(browser);
  }finally{await browser.close();}
}

async function checkEditor(browser) {
  const context=await browser.newContext({viewport:{width:1280,height:960}});
  const user={id,email:'fixture@example.test',email_confirmed_at:'2026-08-01T00:00:00Z',created_at:'2026-08-01T00:00:00Z',
    role:'authenticated',aud:'authenticated',user_metadata:{username:'fixture'},app_metadata:{provider:'email',providers:['email']}};
  const exp=Math.floor(Date.now()/1000)+86400;
  const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const session={user,access_token:encode({alg:'HS256'})+'.'+encode({sub:id,role:'authenticated',aal:'aal2',exp})+'.test',
    refresh_token:'fixture-only',expires_at:exp};
  await context.addInitScript(value=>localStorage.setItem('aiearn-supabase-session',JSON.stringify(value)),session);
  const writes=[];
  const exportCursors=[];
  await context.route('**/*', async route=>{
    const request=route.request();
    const url=new URL(request.url());
    if(url.pathname.startsWith('/auth/v1/')) return route.fulfill({json:url.pathname.endsWith('/user')?user:session,headers:{'Access-Control-Allow-Origin':'*'}});
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/api/admin/access')return route.fulfill({json:{role:'super_admin'}});
    if(url.pathname==='/api/admin/blog-newsletter'){
      if(request.method()==='POST'){
        const body=request.postDataJSON();
        assert.equal(body.action,'export');
        exportCursors.push(body.cursor);
        return route.fulfill({contentType:'text/csv',headers:{'X-Newsletter-Next':body.cursor?'':'next-page'},
          body:body.cursor?'subscriber-b@example.test\r\n':'Email\r\nsubscriber-a@example.test\r\n'});
      }
      return route.fulfill({json:{stats:{active:1},subscribers:[],page:1,hasMore:false}});
    }
    if(url.pathname==='/api/admin/blog'){
      if(request.method()==='POST'){
        const write=request.postDataJSON();writes.push(write);
        return route.fulfill({json:{id,revision:writes.length,state:'draft',publicationAt:null,updatedAt:article.updatedAt,
          article:write.article,category,published:null}});
      }
      const section=url.searchParams.get('section');
      return route.fulfill({json:section==='taxonomy'?{categories:[category],tags:[]}:section==='overview'?{total:1}:{articles:[],total:0}});
    }
    if(url.pathname.startsWith('/api/')) return route.fulfill({json:{counts:{},maintenance:false}});
    return route.continue();
  });
  const page=await context.newPage();
  try{
    await page.goto(origin+'/admin/blog');
    await page.getByRole('button',{name:'Articles',exact:true}).click();
    await page.getByRole('button',{name:'New article'}).click();
    await page.getByRole('textbox',{name:'Title',exact:true}).fill('Fixture draft');
    assert.equal(await page.getByRole('textbox',{name:'URL slug'}).inputValue(),'fixture-draft');
    await page.getByRole('textbox',{name:'Article content'}).fill('Editor writes a structured draft.');
    await page.getByRole('button',{name:'Preview draft'}).click();
    await page.locator('.blog-preview').getByText('Editor writes a structured draft.').waitFor();
    for(let attempt=0;attempt<35&&writes.length===0;attempt++)await delay(150);
    assert.equal(writes.length,1);
    assert.equal(writes[0].action,'save');
    assert.equal(writes[0].article.content.type,'doc');
    assert.match(JSON.stringify(writes[0].article.content),/structured draft/);
    await page.getByRole('button',{name:'Newsletter Subscribers',exact:true}).click();
    const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Export active subscribers'}).click()]);
    assert.equal(download.suggestedFilename(),'aiearn-newsletter-subscribers.csv');
    assert.equal(await readFile(await download.path(),'utf8'),'Email\r\nsubscriber-a@example.test\r\nsubscriber-b@example.test\r\n');
    assert.deepEqual(exportCursors,['','next-page']);
  }finally{await context.close();}
}
