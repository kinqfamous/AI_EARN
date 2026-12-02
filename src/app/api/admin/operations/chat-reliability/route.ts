import { adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';
import { isOperationsReportingEnabled } from '@/lib/admin/operations-reporting';

export const dynamic = 'force-dynamic';

const tiers = new Set(['all', 'free', 'starter', 'basic', 'pro', 'business', 'elite']);
const windows = new Set([1, 7, 30, 90]);
function isoDay(value: string | null, end: boolean) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
  return Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value ? null : parsed;
}

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!isOperationsReportingEnabled()) return Response.json({ code: 'OPERATIONS_REPORTING_DISABLED' }, { status: 503, headers: noStoreHeaders() });

  const params = new URL(request.url).searchParams;
  const rawDays = Number(params.get('days') ?? 7);
  const tier = params.get('tier') ?? 'all';
  const rawPage = Number(params.get('page') ?? 0);
  const page = Number.isInteger(rawPage) && rawPage >= 0 ? rawPage : -1;
  if (page < 0 || page > 2000) return Response.json({ code: 'INVALID_QUERY' }, { status: 400, headers: noStoreHeaders() });
  const fromText = params.get('from');
  const toText = params.get('to');
  const hasCustomRange = Boolean(fromText || toText);
  const from = hasCustomRange ? isoDay(fromText, false) : null;
  const to = hasCustomRange ? isoDay(toText, true) : null;
  const customDays = from && to ? Math.ceil((to.valueOf() - from.valueOf() + 1) / 86_400_000) : null;
  if ((!hasCustomRange && !windows.has(rawDays)) || (hasCustomRange && (!from || !to || from > to ||
      toText! > new Date().toISOString().slice(0, 10) || !customDays || customDays > 90)) || !tiers.has(tier)) {
    return Response.json({ code: 'INVALID_QUERY' }, { status: 400, headers: noStoreHeaders() });
  }
  const days = customDays ?? rawDays;
  const since = from ?? new Date(Date.now() - rawDays * 86_400_000);
  const until = to ?? new Date();
  try {
    const snapshot = await adminRpc<Record<string, unknown>>('admin_chat_reliability_snapshot', {
      p_since: since.toISOString(), p_until: until.toISOString(), p_tier: tier,
      p_defect_limit: 50, p_defect_offset: page * 50,
    });
    return Response.json({ ...snapshot, days, tier, defectPage: page, defectPageSize: 50 }, { headers: noStoreHeaders() });
  } catch (error) {
    const cause = error as { databaseCode?: unknown; status?: unknown } | null;
    const code = typeof cause?.databaseCode === 'string' && /^[A-Z0-9]{5,8}$/.test(cause.databaseCode)
      ? cause.databaseCode : 'UNKNOWN';
    console.error('[admin-chat-reliability]', { code, status: cause?.status ?? null });
    return Response.json({ code: 'CHAT_RELIABILITY_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() });
  }
}
