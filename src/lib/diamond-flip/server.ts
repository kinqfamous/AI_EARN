import 'server-only';
import { flipDeploymentChecks } from './deployment';
import { adminRpc, noStoreHeaders } from '@/lib/admin/auth';
export const flipHeaders = noStoreHeaders();
export const flipEnabled = () => process.env.DIAMOND_FLIP_ENABLED === 'true';
export const flipDeployment = () => flipDeploymentChecks(process.env);
// The database evaluates one shared availability state for every deployment.
export function flipArgs() { return { p_allow: flipEnabled(), p_testing: false }; }
export const flipRpc = adminRpc;
export function flipFailure(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  const known = /^(Diamond Flip is not accepting new participation|Launch time must be in the future|Account restricted|Maintenance enabled|Active paid membership required|Current Diamond Flip terms required|Idempotency key conflict|Commitment expired|Invalid wager|Please wait before your next flip|Insufficient available diamonds|Your wager exceeds the available pool risk limit\. Please reduce your stake\.|Invalid liquidity request|Invalid deposit|Accepted flips must settle before liquidity or mode changes\. Please retry shortly\.|Deposit too small for current share price|Withdrawal exceeds current position value|Liquidity is backing accepted flips\. Please retry shortly\.|Last provider must withdraw the full remaining pool value|No claimable profits|Claim preview required|Claim preview expired\. Please review a fresh confirmation\.|Claim preview changed\. Please review a fresh confirmation\.|Trader fee changed\. Please review a fresh confirmation\.|Fee rates must be integer basis points|Fee rate out of range|Diamond Flip Stake claims burn 10%|Invalid configuration or audit reason)$/;
  const failure = error as { databaseCode?: unknown; status?: unknown };
  const databaseCode = typeof failure?.databaseCode === 'string' && /^[A-Z0-9]{5,10}$/.test(failure.databaseCode) ? failure.databaseCode : 'UNKNOWN';
  const status = typeof failure?.status === 'number' ? failure.status : null;
  if (message==='Settings changed in another session. Refresh before saving.'||message==='Preference changed in another session. Refresh before saving.') return Response.json({code:'REVISION_CONFLICT',message},{status:409,headers:flipHeaders});
  if (message==='Explicit resume required')return Response.json({code:'EXPLICIT_RESUME_REQUIRED',message:'Use the explicit resume control to leave emergency pause.'},{status:409,headers:flipHeaders});
  if (message==='Request budget exceeded. Please retry shortly.')return Response.json({code:'RATE_LIMITED',message},{status:429,headers:{...flipHeaders,'Retry-After':'60'}});
  if (message === 'Current Diamond Flip terms required') return Response.json({ code: 'TERMS_VERSION_STALE', message: 'These terms are no longer current. Please review and accept the latest version.' }, { status: 409, headers: flipHeaders });
  if (/^(Claim preview (expired|changed)|Trader fee changed)/.test(message)) return Response.json({ code: 'FEE_CONFIRMATION_STALE', message }, { status: 409, headers: flipHeaders });
  if (known.test(message)) return Response.json({ code: 'DIAMOND_FLIP_REQUEST_REJECTED', message }, { status: 400, headers: flipHeaders });
  const diagnosticId = crypto.randomUUID();
  console.error('[diamond-flip-request-failed]', { diagnosticId, databaseCode, status });
  if (databaseCode === '42501') return Response.json({ code: 'DIAMOND_FLIP_PERMISSION_DENIED', message: 'The server could not authorize this request. Please contact support with the reference below.', diagnosticId }, { status: 503, headers: flipHeaders });
  return Response.json({ code: 'DIAMOND_FLIP_UNAVAILABLE', message: 'Diamond Flip is temporarily unavailable. Your accepted transactions remain recoverable.', diagnosticId }, { status: 503, headers: flipHeaders });
}

/** Sanitized server diagnostics for an already authorized administrator. */
export async function flipAdminDiagnostics(userId: string) {
 const environment = flipDeployment();
 try {
  const database = await adminRpc<Record<string, unknown>>('diamond_flip_diagnostics', { p_actor: userId });
  return { environment, database: { ...database, available: true } };
 } catch (error) {
  const failure = error as { databaseCode?: string };
  return { environment, database: { available: false, code: failure.databaseCode === 'PGRST202' ? 'DIAMOND_FLIP_MIGRATION_REQUIRED' : 'DATABASE_DIAGNOSTICS_UNAVAILABLE' } };
 }
}

/** No SQL text or arbitrary database messages are sent to the browser or logs. */
export function flipAdminFailure(error: unknown, operation: string) {
 const failure = error as { databaseCode?: string; status?: number; message?: string };
 const databaseCode = typeof failure.databaseCode === 'string' && /^[A-Z0-9]{5,10}$/.test(failure.databaseCode) ? failure.databaseCode : 'UNKNOWN';
 const diagnosticId = crypto.randomUUID();
 console.error('[diamond-flip-admin]', { operation, diagnosticId, databaseCode, status: failure.status || null });
 const mapped: Record<string, string> = {
  '42703': 'Diamond Flip database schema is out of date. Review and apply the current Diamond Flip migrations.',
  '42P01': 'Required Diamond Flip tables are missing. Review the Diamond Flip migration chain.',
  '42883': 'A required Diamond Flip database function is missing. Review the Diamond Flip migration chain.',
  PGRST202: 'A Diamond Flip RPC is missing from the database API. Review the migrations and reload the PostgREST schema cache.',
  '42501': 'The server database role lacks the required Diamond Flip permissions. Review the RPC grants.',
  '23514': 'The settings violate a database limit. Check wager increments, fee ranges and risk percentages.',
  '23502': 'A required setting is missing. Reload the current configuration and try again.',
  '22007': 'The launch date is invalid. Select a valid future date and time.',
  '22P02': 'A setting has an invalid format. Use whole-number limits and the supported percentage precision.',
 };
 if (mapped[databaseCode]) return Response.json({ code: 'DIAMOND_FLIP_ADMIN_CONFIGURATION_ERROR', message: mapped[databaseCode], diagnosticId }, { status: ['23514','23502','22007','22P02'].includes(databaseCode) ? 400 : 503, headers: flipHeaders });
 return flipFailure(error);
}

export function logFlipAvailabilityFailure(error: unknown) {
 const failure = error as { databaseCode?: string; status?: number };
 const databaseCode = typeof failure.databaseCode === 'string' && /^[A-Z0-9]{5,10}$/.test(failure.databaseCode) ? failure.databaseCode : 'UNKNOWN';
 console.warn('[diamond-flip-availability]', { databaseCode, status: failure.status || null });
}
