import { createServer } from 'node:http';

export const names=['Business','Education','Career','Creativity'];
export const categories=names.map(name=>({slug:name.toLowerCase(),name}));
export const sampleBody='Draft a private sample budget for a neighborhood shop, including a fixed-cost table and a one-week test.';
export const prompts=[
  ['11111111-1111-4111-8111-111111111111','shop-budget','Plan a shop budget','Create a practical budget for a neighborhood store.','business'],
  ['22222222-2222-4222-8222-222222222222','study-physics','Review physics','Build a revision plan for introductory physics with practice questions.','education'],
  ['33333333-3333-4333-8333-333333333333','career-portfolio','Plan a portfolio','Develop exercises to demonstrate career skills through small projects.','career'],
].map(([id,slug,title,description,category],i)=>({id,slug,title,description,category,publishedAt:'2026-11-21T00:00:00Z',
  updatedAt:'2026-11-21T00:00:00Z',featured:false,indexable:i===0}));
export function catalog({p_category,p_slug,p_query,p_offset=0}={}) {
  const matching=prompts.filter(item=>(!p_slug||item.slug===p_slug)&&(!p_category||item.category===p_category)
    &&(!p_query||item.title.toLowerCase().includes(p_query.toLowerCase())));
  return {categories,items:matching.slice(p_offset,p_offset+15),
    picks:prompts,trending:[prompts[0]],announcement:prompts[0],page:Math.floor(p_offset/15)+1,perPage:15,hasNext:matching.length>p_offset+15};
}
export function startPromptFixture() {
  const server=createServer(async(req,res)=>{
    try {
      const chunks=[];
      for await (const chunk of req) chunks.push(chunk);
      const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):{};
      let result;
      if (req.url==='/rest/v1/rpc/prompt_library_catalog') result=catalog(body);
      if (req.url==='/rest/v1/rpc/prompt_library_announcement') result=prompts[0];
      if (req.url==='/rest/v1/rpc/prompt_library_sitemap') result=prompts.filter(item=>item.indexable).map(({slug,updatedAt})=>({slug,updatedAt}));
      res.writeHead(result===undefined?503:200,{'content-type':'application/json'});
      res.end(JSON.stringify(result??{code:'FIXTURE_UNAVAILABLE'}));
    } catch { res.writeHead(400).end(); }
  });
  return server.listen(3118,'127.0.0.1');
}
if (process.argv[1]===new URL(import.meta.url).pathname) startPromptFixture();
