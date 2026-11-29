import 'server-only';
import { createHash } from 'node:crypto';
import { adminRpc } from '@/lib/admin/auth';
import { assessFraud, type Assessment, type FraudSample } from './core';

export function findingFingerprint(assessment: Assessment) {
  const findings = assessment.findings.map(({ rule, accountIds }) => ({ rule, accounts: [...new Set(accountIds)].sort() }));
  return createHash('sha256').update(JSON.stringify(findings)).digest('hex');
}

type SavedAssessment = {
  rules?: { evaluated: number; matches: number; alerts: number; errors: string[] };
};

/** Called only by the staff monitoring endpoint, never by a business transaction. */
export async function inspectFraud(userId: string, actorId: string) {
  const started = Date.now();
  const sample = await adminRpc<FraudSample>('fraud_sample_activity', { p_user_id: userId, p_actor_id: actorId });
  const assessment = assessFraud(sample);
  const fingerprint = findingFingerprint(assessment);
  const result = await adminRpc<SavedAssessment>('fraud_save_assessment', {
    p_actor_id: actorId, p_user_id: userId, p_assessment: assessment,
    p_events: sample.events, p_fingerprint: fingerprint,
  });
  // Preserve database error codes for the route's safe diagnostics. Retrying an
  // inspection re-reads committed activity and cannot repeat a financial action.
  return { result, durationMs: Date.now() - started };
}
