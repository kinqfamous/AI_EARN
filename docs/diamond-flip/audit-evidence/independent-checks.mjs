import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { quoteWager, diamondFee, countdownSeconds } from '../../../src/lib/diamond-flip/rules.ts';
import { verifyFlip } from '../../../src/lib/diamond-flip/verify.ts';
let checks=0;
const check=(name,fn)=>{fn();checks++;console.log('PASS '+name);};
check('independent integer oracle: 7 requested wagers, 7 fee rates, both outcomes',()=>{
 for(const w of [10n,20n,50n,100n,110n,500n,1000n])for(const r of [0n,1n,333n,1000n,1250n,5000n,9900n]){
  const q=quoteWager(w,r),fee=w*r/10000n,net=w-fee;
  assert.deepEqual([q.fee,q.netWager,q.winningPayout],[fee,net,2n*net]);
  for(const win of [true,false])assert.equal(-w+(win?2n*net:0n)+(win?-net:net)+fee,0n);
 }
});
check('default claim fee can be avoided by repeated small full claims',()=>{
 assert.equal(diamondFee(9n,1000n),0n);
 assert.equal(12n*diamondFee(9n,1000n),0n);
 assert.equal(diamondFee(108n,1000n),10n);
});
check('timestamp incompatibility reproduced against actual production helper',()=>{
 for(const value of ['2026-11-12T12:00:00+00:00','2026-11-12T12:00:00.123456+00:00','2026-11-12T12:00:00.123456Z']){
  assert.ok(Number.isFinite(Date.parse(value)));
  assert.throws(()=>countdownSeconds(value,Date.parse('2026-11-11T12:00:00Z')),RangeError);
 }
});
// Synthetic proofs only: no endpoint, seed database, or real financial data.
const roundId='12345678-1234-4123-8123-123456789abc',clientSeed='ab'.repeat(32);
const makeProof=byte=>{const seed=Buffer.alloc(32,byte),commitment=createHash('sha256').update(seed).digest('hex');const bit=createHmac('sha256',seed).update(`diamond-flip:v1:${roundId}:${clientSeed}`).digest()[0]&1;return{roundId,clientSeed,serverSeed:seed.toString('hex'),commitment,outcome:bit?'tails':'heads'};};
const a=makeProof(1),b=makeProof(2);
assert.notEqual(a.commitment,b.commitment);
assert.equal(await verifyFlip(a),true);assert.equal(await verifyFlip(b),true);
checks++;console.log('PASS verifier accepts two different self-consistent commitments for the same round/client seed; original commitment must be anchored separately');
check('fee splitting also affects configured fractional trader fees',()=>{
 assert.equal(quoteWager(10n,333n).fee*10n,0n);
 assert.equal(quoteWager(100n,333n).fee,3n);
});
console.log(JSON.stringify({groups:checks,assertionFailures:0,scope:'actual quote/countdown/verifier helpers; NOT database integration'}));
