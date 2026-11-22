import 'server-only';
import { adminDb } from '@/lib/admin/auth';
import { validNetworkKey, verifiedNetworkEvidence } from './network';

export function fraudMonitoringSettings() {
  const key = process.env.FRAUD_NETWORK_HMAC_KEY?.trim() ?? '';
  const windowHours = Number(process.env.FRAUD_NETWORK_WINDOW_HOURS ?? '168');
  return {
    enabled: process.env.FRAUD_MONITORING_ENABLED === 'true',
    key,
    windowHours: Number.isInteger(windowHours) && windowHours >= 1 && windowHours <= 720 ? windowHours : null,
  };
}

type Attempt =
  | { type: 'reward_replay'; ref: string; conversationId: string }
  | { type: 'foreign_entitlement'; ref: string }
  | { type: 'task_proof'; ref: string; publicUrl?: string; xPostUrl?: string }
  | { type: 'social_proof'; ref: string; postId: string }
  | { type: 'payment_signature'; ref: string; signature: string }
  | { type: 'payment_invoice_key'; ref: string; planId: string }
  | { type: 'prediction_wager'; ref: string; entries: Array<{ key: string; number: number }> };

function requestWaitUntil() {
  // The Netlify Next adapter supplies this request lifecycle hook.
  const runtime = globalThis as Record<symbol, { get(): { waitUntil?: (promise: Promise<void>) => void } } | undefined>;
  try { return runtime[Symbol.for('@next/request-context')]?.get()?.waitUntil; }
  catch { return undefined; }
}

function monitoringWork(name: string, args: Record<string, unknown>, requireLifecycle = false) {
  const waitUntil = requestWaitUntil();
  if (!waitUntil && requireLifecycle) return;
  const work = adminDb(`rpc/${name}`, {
    method: 'POST', body: JSON.stringify(args), signal: AbortSignal.timeout(2_000),
  }).then(() => {}).catch(error => {
    const code = (error as { databaseCode?: unknown } | null)?.databaseCode;
    console.warn('[fraud-monitoring] automatic evaluation failed', {
      operation: name, code: typeof code === 'string' && /^[A-Z0-9]{5,10}$/.test(code) ? code : 'unavailable',
    });
  });
  try { if (waitUntil) { waitUntil(work); return; } }
  catch { /* The bounded task is also safe on a runtime without the lifecycle hook. */ }
  return work;
}

export function monitorAuthenticatedActivity(request: Request, userId: string) {
  const settings = fraudMonitoringSettings();
  if (!settings.enabled) return;
  const networkKey = settings.windowHours !== null && validNetworkKey(settings.key)
    ? verifiedNetworkEvidence(request, settings.key) : null;
  return monitoringWork('fraud_process_activity', {
    p_user_id: userId, p_network_key: networkKey, p_window_hours: settings.windowHours,
  });
}

export function monitorFraudAttempt(userId: string, attempt: Attempt) {
  if (process.env.FRAUD_MONITORING_ENABLED !== 'true') return;
  const { type, ref, ...context } = attempt;
  return monitoringWork('fraud_record_attempt', {
    p_user_id: userId, p_type: type, p_reference: ref, p_context: context,
  });
}


export function monitorCommittedWithdrawal(withdrawalId: string) {
  if (process.env.FRAUD_MONITORING_ENABLED !== 'true') return;
  // Successful financial responses always proceed immediately. The existing
  // authenticated activity path can catch up on hosts without waitUntil.
  void monitoringWork('fraud_record_committed_signal', {
    p_source: 'withdrawal_submitted', p_references: [withdrawalId],
  }, true);
}
