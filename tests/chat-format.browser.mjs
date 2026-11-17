// Local production-build rendering check. Every account/API request is intercepted.
import assert from 'node:assert/strict';
import {browser,setup,origin} from './helpers/campaign-browser.mjs';
const now=new Date().toISOString(), day=now.slice(0,10), conversationId='77777777-7777-4777-8777-777777777777';
const reply=`Ah, yes! The platform does have a published roadmap (you can check it out at **/roadmap**), which gives you a look at where AI EARN is heading.

These are future development directions, not guaranteed launch dates or airdrops:

* **Diamond Market (Planned):** A planned peer-to-peer market.
* **Community NFT Utilities (Planned):** Plans for NFT utility and participation conditions.
* **Native Token & On-Chain Expansion (Planned):** Developing an on-chain ecosystem.

These are future directions, without promised dates or token valuations.`;
const snapshot={conversations:[{id:conversationId,userId:'33333333-3333-4333-8333-333333333333',title:'Roadmap formatting',utcDate:day,createdAt:now,updatedAt:now,source:'verified'}],messages:[
 {id:'88888888-8888-4888-8888-888888888888',conversationId,role:'user',content:'what about the roadmap? Keep **my exact text**.',status:'complete',createdAt:now},
 {id:'99999999-9999-4999-8999-999999999999',conversationId,role:'assistant',content:reply,status:'complete',createdAt:now},
],legacyImportComplete:true};
async function check(body){
 await body.locator('strong').filter({hasText:'Diamond Market (Planned):'}).waitFor();
 assert.equal(await body.locator('strong').count(),4);
 const text=await body.innerText();
 assert.doesNotMatch(text,/\*\*|(?:^|\n)\s*\*\s/);
 assert.equal((text.match(/• /g)||[]).length,3);
}
try{
 for(const width of [390,1280])for(const dark of [false,true])for(const escaped of [false,true]){
  const t=await setup(width,dark,null);
  try{
   await t.context.route('**/api/chat/history',r=>r.fulfill({json:{...snapshot,messages:snapshot.messages.map(m=>m.role==='assistant'&&escaped?{...m,content:m.content.replace(/\*/g,'\\*')}:m)}}));
   await t.context.route('**/api/chat',r=>r.fulfill({json:{utcDate:day,quotaResetAt:null}}));
   await t.page.goto(origin+'/chat');
   await check(t.page.locator('.message:not(.user)').filter({hasText:'published roadmap'}));
   if(process.env.CHAT_FORMAT_SCREENSHOTS==='1') await t.page.screenshot({path:`/tmp/chat-format-${width}-${dark?'dark':'light'}-${escaped?'escaped':'normal'}.png`,fullPage:true});
   assert.ok((await t.page.locator('.message.user').innerText()).includes('**my exact text**'));
   await t.page.goto(origin+'/dashboard');
   await check(t.page.locator('.dashboard-chat-preview .preview-line:not(.from-user) > span'));
   console.log(`PASS roadmap bold labels and list bullets in Full Chat and Home Chat: ${width}px ${dark?'dark':'light'} ${escaped?'escaped':'normal'}`);
  }finally{await t.context.close();}
 }
}finally{await browser.close();}
