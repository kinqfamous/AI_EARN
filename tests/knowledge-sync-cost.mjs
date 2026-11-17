import {writeFileSync} from 'node:fs';
import {bundledRoadmap,roadmapReference} from '../src/lib/roadmap/published.ts';
import {buildKnowledgeContext,MAX_KNOWLEDGE_CHARS,routeKnowledge} from '../src/lib/knowledge/core.ts';
const examples=['What is AI EARN roadmap?','What is the Diamond Market?','AI EARN community NFT utilities','AI EARN native token vision','Explain photosynthesis.'].map(question=>{
 const topics=routeKnowledge([{role:'user',content:question}]);
 const context=topics.includes('roadmap')?buildKnowledgeContext([],roadmapReference(bundledRoadmap,question)):'';
 return {question,topics,additionalContextChars:context.length,estimatedAdditionalTokens:Math.ceil(context.length/4)};
});
const data={method:'Characters / 4; not Gemini tokenization or measured Netlify billing.',maxKnowledgeChars:MAX_KNOWLEDGE_CHARS,modelCallsForSynchronization:0,newScheduledFunctions:0,ordinaryExtraDatabaseRequests:0,roadmapChatPublicRequests:2,roadmapPagePublicRequests:1,examples};
writeFileSync('docs/ai-knowledge-sync-cost-estimates.json',JSON.stringify(data,null,2)+'\n');console.log(JSON.stringify(data,null,2));
