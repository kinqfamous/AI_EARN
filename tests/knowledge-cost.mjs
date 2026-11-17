import {readFileSync,writeFileSync} from 'node:fs';
import {buildKnowledgeContext,routeKnowledge,MAX_KNOWLEDGE_CHARS} from '../src/lib/knowledge/core.ts';
const {PGlite}=await import(process.env.KNOWLEDGE_PGLITE_MODULE || '@electric-sql/pglite');
const db=new PGlite();
try {
await db.exec(readFileSync('tests/sql/knowledge_bootstrap.sql','utf8'));
await db.exec(readFileSync('supabase/migrations/202611160003_public_ai_knowledge.sql','utf8'));
const examples=[];
for(const question of ['What is AI EARN?','Am I earning diamonds by talking to you?','How can I earn more diamonds?','How do referrals work?','Which plan gives more diamonds?','Explain photosynthesis.']) {
 const topics=routeKnowledge([{role:'user',content:question}]);
 let context='';
 if(topics.length) {const result=await db.query('select public_ai_knowledge($1::text[],null) as result',[topics]);context=buildKnowledgeContext(result.rows[0].result.entries);}
 examples.push({question,topics,staticContextChars:context.length,estimatedStaticTokens:Math.ceil(context.length/4),dynamicDataExcluded:topics.includes('plans')||topics.includes('referrals')});
}
const old=readFileSync(process.env.KNOWLEDGE_BASELINE_CHAT_SOURCE || '/tmp/aiearn-chat-baseline.ts','utf8');
const current=readFileSync('src/app/api/chat/route.ts','utf8');
const system=s=>s.match(/const SYSTEM_INSTRUCTION = '(.*?)';/s)[1];
const result={method:'Character count / 4 is an estimate, not Gemini tokenization. Dynamic settings are excluded from these static examples. No live input-token average or Netlify billed compute was measured.',originalSystemEstimatedTokens:Math.ceil(system(old).length/4),currentSystemEstimatedTokens:Math.ceil(system(current).length/4),maxKnowledgeChars:MAX_KNOWLEDGE_CHARS,maxEstimatedKnowledgeTokens:Math.ceil(MAX_KNOWLEDGE_CHARS/4),examples};
writeFileSync('docs/ai-knowledge-cost-estimates.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));
} finally {await db.close();}
