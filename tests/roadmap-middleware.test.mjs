import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { NextRequest } from 'next/server.js';
const originModule = new URL('../src/lib/security/request-origin.ts', import.meta.url).href;
const source = (await readFile(new URL('../src/middleware.ts', import.meta.url),'utf8'))
  .replace("'next/server'",JSON.stringify(import.meta.resolve('next/server.js')))
  .replace("'@/lib/security/request-origin'",JSON.stringify(originModule));
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {middleware}=await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const previous={cutoff:process.env.AUTH_FRESH_LOGIN_AFTER,context:process.env.CONTEXT,build:process.env.AI_EARN_OPERATIONS_BUILD_CONTEXT};
process.env.AUTH_FRESH_LOGIN_AFTER='9999999999';
try {
  for(const hostname of ['aiearn.chat','testing--aiearnchat.netlify.app']) {
    for(const path of ['/roadmap','/api/public/roadmap/supply']) {
      const result=await middleware(new NextRequest(`https://${hostname}${path}`,{headers:{authorization:'Bearer expired.invalid.token'}}));
      assert.equal(result.status,200);
      assert.equal(result.headers.get('location'),null);
    }
  }
  for(const path of ['/api/diamonds','/api/admin/overview','/api/profile/settings','/api/diamond-flip','/api/referrals','/api/notifications']) {
    assert.equal((await middleware(new NextRequest(`https://aiearn.chat${path}`,{headers:{authorization:'Bearer expired.invalid.token'}}))).status,401);
  }
  process.env.CONTEXT='branch-deploy';
  assert.equal((await middleware(new NextRequest('https://preview.aiearn.chat/'))).headers.get('x-robots-tag'),'noindex, nofollow');
  delete process.env.CONTEXT;
  process.env.AI_EARN_OPERATIONS_BUILD_CONTEXT='deploy-preview';
  assert.equal((await middleware(new NextRequest('https://preview.aiearn.chat/privacy-policy'))).headers.get('x-robots-tag'),'noindex, nofollow');
  process.env.CONTEXT='production';
  for(const path of ['/','/roadmap','/careers','/blog','/prompts','/terms-of-service']) {
    assert.equal((await middleware(new NextRequest(`https://aiearn.chat${path}`))).headers.get('x-robots-tag'),null);
    assert.equal((await middleware(new NextRequest(`https://testing--aiearnchat.netlify.app${path}`))).headers.get('x-robots-tag'),'noindex, nofollow');
  }
  assert.equal((await middleware(new NextRequest('https://aiearn.chat/',{headers:{host:'aiearnchat.netlify.app'}}))).headers.get('x-robots-tag'),'noindex, nofollow');
  console.log('PASS production/branch public read allowlist, stale private bearer rejection and branch noindex');
} finally {
  for(const [key,value] of [['AUTH_FRESH_LOGIN_AFTER',previous.cutoff],['CONTEXT',previous.context],['AI_EARN_OPERATIONS_BUILD_CONTEXT',previous.build]]) {
    if(value===undefined) delete process.env[key];else process.env[key]=value;
  }
}
