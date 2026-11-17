/** Investigation hypotheses only. This module must never decide eligibility or enforcement. */
export const FRAUD_MODE = 'monitoring_only' as const;
export const fraudUserId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export type Observation = { key: string; category: string; userId: string; occurredAt: string; outcome: string; sourceId: string };
export type AccountSample = {
  userId: string; createdAt: string; sharedWithdrawalIds: string[];
  rewards: Array<{ id: string; at: string }>;
  referralIds: string[];
};
export type FraudSample = { userId: string; sampledAt: string; accounts: AccountSample[]; events: Observation[]; truncated: boolean };
export type Finding = { rule: string; family: string; points: number; explanation: string; accountIds: string[]; sourceIds: string[] };
export type Assessment = { mode: typeof FRAUD_MODE; score: number; severity: 'low' | 'medium' | 'high' | 'critical'; findings: Finding[]; accountIds: string[]; sampledAt: string; truncated: boolean };

function synchronized(a: AccountSample, b: AccountSample) {
  // Distinct completed requests, on at least three UTC days; activity alone is never a link.
  const days = new Set<string>();
  for (const event of a.rewards) {
    const at = Date.parse(event.at);
    if (b.rewards.some(other => Math.abs(Date.parse(other.at) - at) <= 5000)) days.add(event.at.slice(0, 10));
  }
  return days.size >= 3;
}

export function assessFraud(sample: FraudSample): Assessment {
  const subject = sample.accounts.find(a => a.userId === sample.userId);
  if (!subject) throw new Error('Missing subject');
  const findings: Finding[] = [];
  // Only direct recorded destination links. No graph closure or IP/device inference.
  const linked = sample.accounts.filter(a => a.userId !== sample.userId && a.sharedWithdrawalIds.length > 0);
  if (linked.length) {
    findings.push({ rule: 'shared_destination_v1', family: 'destination', points: 15,
      explanation: 'Accounts used the same withdrawal destination within 30 days. Shared custody and household wallets are legitimate explanations.',
      accountIds: [subject.userId, ...linked.map(a => a.userId)], sourceIds: linked.flatMap(a => a.sharedWithdrawalIds) });
    const coordinated = linked.filter(a => synchronized(subject, a));
    if (coordinated.length >= 2) findings.push({ rule: 'coordinated_rewards_v1', family: 'behavior', points: 40,
      explanation: 'At least three directly linked accounts completed rewards within five seconds on at least three days. Timing is an inference requiring human review.',
      accountIds: [subject.userId, ...coordinated.map(a => a.userId)], sourceIds: [subject, ...coordinated].flatMap(a => a.rewards.map(r => r.id)) });
    const referralLinked = linked.filter(a => a.referralIds.length > 0);
    if (referralLinked.length >= 2) findings.push({ rule: 'linked_referrals_v1', family: 'referral', points: 30,
      explanation: 'Multiple accounts with direct destination evidence also have direct referral relationships. Referral eligibility is unchanged.',
      accountIds: [subject.userId, ...referralLinked.map(a => a.userId)], sourceIds: referralLinked.flatMap(a => a.referralIds) });
    const recent = linked.filter(a => Math.abs(Date.parse(a.createdAt) - Date.parse(subject.createdAt)) <= 3600000);
    if (recent.length >= 3) findings.push({ rule: 'linked_creation_burst_v1', family: 'creation', points: 15,
      explanation: 'At least four directly linked accounts were created within an hour. Signup timing is weak evidence.',
      accountIds: [subject.userId, ...recent.map(a => a.userId)], sourceIds: [] });
  }
  const score = Math.min(100, findings.reduce((sum, f) => sum + f.points, 0));
  const families = new Set(findings.map(f => f.family)).size;
  const severity = score >= 85 && families >= 3 ? 'critical' : score >= 65 && families >= 3 ? 'high' : score >= 30 ? 'medium' : 'low';
  return { mode: FRAUD_MODE, score, severity, findings, accountIds: [subject.userId, ...linked.map(a => a.userId)], sampledAt: sample.sampledAt, truncated: sample.truncated };
}
