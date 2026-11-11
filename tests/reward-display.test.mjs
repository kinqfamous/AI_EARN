import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rewardReplyLabel, rewardBudgetLabel } from '../src/lib/subscriptions/reward-display.ts';
import { nextRewardSlot } from '../src/lib/subscriptions/reward-allocation.ts';

test('all active tiers and stacked buckets describe variable rewards instead of a fabricated zero rate',()=>{
 for(const budget of [7,16,29,93,317,667,124]) {
  assert.equal(rewardReplyLabel({policyActive:true,dailyDiamondPotential:budget,eligibleDiamondsPerChat:0}),'Rewards vary by eligible chat');
 }
 assert.equal(rewardReplyLabel({policyActive:true,dailyDiamondPotential:0,eligibleDiamondsPerChat:0}),'No eligible rewards remaining');
 assert.equal(rewardReplyLabel({policyActive:true,dailyDiamondPotential:22,eligibleDiamondsPerChat:0}),'Rewards vary by eligible chat','Free exhausted, paid remains');
 assert.equal(rewardReplyLabel({policyActive:true,dailyDiamondPotential:7,eligibleDiamondsPerChat:0}),'Rewards vary by eligible chat','paid exhausted, Free remains');
 assert.equal(rewardReplyLabel({policyActive:false,dailyDiamondPotential:10,eligibleDiamondsPerChat:1}),'1 ◆ / eligible reply');
 assert.equal(rewardBudgetLabel(true),'Remaining daily reward budget');
 const app=readFileSync(new URL('../src/components/App.tsx',import.meta.url),'utf8');
 assert.equal((app.match(/rewardReplyLabel\(entitlements\)/g)||[]).length,2);
 assert.ok(app.includes('Date.parse(policySync.nextAt'));
 assert.ok(app.includes("document.addEventListener('visibilitychange', refreshWhenVisible)"));
});

test('remaining-budget allocation restores arbitrary released amounts without changing no-release economics',()=>{
 for(let slots=1;slots<=20;slots++)for(let budget=slots;budget<=slots*5;budget++){
  // Any reachable live count/earned total (including released low/high ordinals).
  for(let used=0;used<slots;used++)for(let earned=0;earned<=budget;earned++){
   const state={key:'paid',kind:'paid',dailyChatSlots:slots,dailyDiamondBudget:budget,monthlyRemaining:budget-earned,usedSlots:used,dailyEarned:earned};
   let total=earned,count=used;
   for(;;){const slot=nextRewardSlot([state]);if(!slot)break;total+=slot.diamonds;count++;state.usedSlots++;state.dailyEarned+=slot.diamonds;state.monthlyRemaining-=slot.diamonds;assert.ok(total<=budget);}
   assert.equal(total,budget);assert.ok(count<=slots);
  }
 }
});
