import 'server-only';
import { adminDb, adminRpc, noStoreHeaders } from '@/lib/admin/auth';
import { requireUser } from '@/lib/public-api';

export const gameEnabled = () => process.env.PREDICTION_GAME_ENABLED === 'true';
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const headers = noStoreHeaders();
export async function gameUser(request: Request) { return requireUser(request).catch(() => null); }
export const gameDb = adminDb;
export const gameRpc = adminRpc;
export function fail(error: unknown, fallback = 'PREDICTION_UNAVAILABLE') {
  const message = error instanceof Error ? error.message : fallback;
  const known = /^(Round closed|Pool capacity exceeded|Personal entry limit|Insufficient available diamonds|Prediction terms not accepted|Active paid membership required|Invalid prediction number|Idempotency key conflict|Account restricted|Maintenance enabled|Prediction game disabled|Round countdown active|Allocation not found|Round not completed|Current prediction terms required|Duplicate idempotency keys)$/;
  return Response.json({ code: known.test(message) ? message.toUpperCase().replaceAll(' ', '_') : fallback, message: known.test(message) ? message : 'Prediction request could not be completed.' }, { status: known.test(message) ? 400 : 503, headers });
}
