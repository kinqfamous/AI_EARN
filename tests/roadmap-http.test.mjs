// Read-only HTTP smoke tests. Run against a local production build only.
import assert from 'node:assert/strict';
const origin=process.env.ROADMAP_TEST_ORIGIN || 'http://127.0.0.1:3107';
assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
for(const headers of [{},{cookie:'aiearn-theme=dark'},{authorization:'Bearer expired.invalid.token'}]) {
  const response=await fetch(origin+'/roadmap',{headers,redirect:'manual'});
  const html=await response.text();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('location'),null);
  for(const copy of ['Phase 1 Ecosystem Roadmap','Roadmap Notice','Diamond Supply Transparency','https://aiearn.chat/roadmap']) assert.ok(html.includes(copy),copy);
  assert.doesNotMatch(html,/airdrop|\d+\s*%/i);
  assert.equal((html.match(/role="tab"/g)||[]).length,6);
  assert.equal((html.match(/role="tabpanel"/g)||[]).length,6);
  assert.equal((html.match(/hidden=""/g)||[]).length,5);
  assert.ok(html.includes('href="#diamond-utility"'));
  assert.ok(html.includes('href="#supply-economics"'));
  assert.ok(html.includes('href="#roadmap-stages"'));
  if(headers.cookie) assert.match(html,/<html[^>]*class="dark-mode"/);
  console.log('PASS direct public document:',Object.keys(headers).join(',')||'anonymous');
}
assert.equal((await fetch(origin+'/roadmap')).status,200);
console.log('PASS repeated navigation/refresh');
for(const path of ['/api/diamonds','/api/profile/settings','/api/admin/overview','/api/diamond-flip','/api/referrals','/api/notifications']) {
  const response=await fetch(origin+path,{redirect:'manual'});
  assert.ok([401,403,503].includes(response.status),path+': '+response.status);
  console.log('PASS private anonymous GET rejected:',path,response.status);
}
const response=await fetch(origin+'/api/public/roadmap/supply');
const data=await response.json();
assert.ok([200,503].includes(response.status));
assert.deepEqual(Object.keys(data).sort(),['status','dataTimestamp','totalSupply','totalBurned','circulatingSupply','stakedLocked'].sort());
if(data.status!=='verified') assert.equal(response.headers.get('cache-control'),'no-store');
if(data.status!=='verified') for(const key of ['totalSupply','totalBurned','circulatingSupply','stakedLocked']) assert.equal(data[key],null);
console.log('PASS public aggregate response:',response.status,data.status);
const post=await fetch(origin+'/api/public/roadmap/supply',{method:'POST',headers:{Origin:origin}});
assert.ok([403,405].includes(post.status));
console.log('PASS reporting mutation unsupported:',post.status);
