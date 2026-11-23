import { adminDb, adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';
import { isOperationsReportingEnabled } from '@/lib/admin/operations-reporting';

export const dynamic = 'force-dynamic';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const tiers = new Set(['all','free','starter','basic','pro','business','elite']);
const statuses = new Set(['all','active','suspended','blocked','expired','cancelled','pending','verified_awaiting_approval','manual_review','approved','rejected','pending_review','payout_preparing','payout_submitted','confirming','reconciliation_required','failed_review_required','rejected_refund_pending','completed','refunded','settled','processing','failed','success','simulation','clarification','unverifiable','disputed','approve','reject','auto_approve']);

function cleanText(value: string | null) { return (value ?? '').trim().slice(0, 80).replace(/[%,()]/g, ''); }
function isoDate(value: string | null, end = false) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

async function matchingUserIds(query: string) {
  if (!query) return null;
  if (uuid.test(query)) return [query];
  const profiles = await adminDb<Array<{ user_id: string }>>(
    `profiles?select=user_id&username=ilike.*${encodeURIComponent(query)}*&limit=200`);
  return profiles.map((row) => row.user_id).filter((id) => uuid.test(id));
}

async function attachUsernames<T extends { user_id?: string | null }>(rows: T[]) {
  const ids = [...new Set(rows.map((row) => row.user_id).filter((id): id is string => Boolean(id && uuid.test(id))))];
  if (!ids.length) return rows.map((row) => ({ ...row, username: 'Unknown user' }));
  const profiles = await adminDb<Array<{ user_id: string; username: string | null }>>(
    `profiles?select=user_id,username&user_id=in.(${ids.join(',')})`);
  const names = new Map(profiles.map((profile) => [profile.user_id, profile.username ?? 'No username']));
  return rows.map((row) => ({ ...row, username: row.user_id ? names.get(row.user_id) ?? 'Unknown user' : 'Unmatched deposit' }));
}

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'STAFF_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!isOperationsReportingEnabled()) return Response.json({ code: 'OPERATIONS_REPORTING_DISABLED' }, { status: 503, headers: noStoreHeaders() });
  const url = new URL(request.url);
  const resource = url.searchParams.get('resource') ?? '';
  const query = cleanText(url.searchParams.get('q'));
  const tier = url.searchParams.get('tier') ?? 'all';
  const status = url.searchParams.get('status') ?? 'all';
  const since = isoDate(url.searchParams.get('from'));
  const until = isoDate(url.searchParams.get('to'), true);
  const page = Number(url.searchParams.get('page') ?? 0);
  const size = Number(url.searchParams.get('size') ?? 50);
  const sort = url.searchParams.get('sort') ?? '';
  const direction = url.searchParams.get('direction') === 'asc' ? 'asc' : 'desc';
  if (!['users','subscriptions','payments','withdrawals','payouts','referrals','tasks','audit'].includes(resource) ||
      !tiers.has(tier) || !statuses.has(status) ||
      !Number.isSafeInteger(page) || page < 0 || page > 100000 ||
      !Number.isSafeInteger(size) || size < 1 || size > 100 ||
      (url.searchParams.has('from') && !since) || (url.searchParams.has('to') && !until)) {
    return Response.json({ code: 'INVALID_QUERY' }, { status: 400, headers: noStoreHeaders() });
  }
  const limit = size + 1;
  const offset = page * size;
  try {
    if (resource === 'users') {
      const result = await adminRpc<{ items: unknown[]; total: string; pageSize: number; offset: number; hasMore: boolean }>(
        'admin_operations_users', { p_query: query, p_tier: tier, p_status: status, p_since: since, p_until: until, p_limit: size, p_offset: offset });
      return Response.json(result, { headers: noStoreHeaders() });
    }

    let path = '';
    let dateColumn = 'created_at';
    let statusColumn = 'status';
    let userColumn = 'user_id';
    let orderColumn = 'created_at';
    if (resource === 'subscriptions') {
      path = 'user_subscriptions?select=id,user_id,plan_id,status,activated_at,expires_at,earned_diamonds,created_at';
      dateColumn = 'created_at'; userColumn = 'user_id';
      orderColumn = ['created_at','expires_at','status','plan_id'].includes(sort) ? sort : dateColumn;
      if (tier !== 'all') path += `&plan_id=eq.${tier}`;
    } else if (resource === 'payments') {
      path = 'crypto_payments?select=signature,intent_id,user_id,amount_usdc_base_units,slot,block_time,status,detected_at';
      dateColumn = 'detected_at'; userColumn = 'user_id';
      orderColumn = ['detected_at','amount_usdc_base_units','status','block_time'].includes(sort) ? sort : dateColumn;
      if (tier !== 'all') {
        const plan = await adminDb<Array<{ id: string }>>(`payment_intents?select=id&plan_id=eq.${tier}&limit=1000`);
        if (!plan.length) path += '&signature=eq.no_matching_plan';
        else path += `&intent_id=in.(${plan.map((row) => row.id).filter((id) => uuid.test(id)).join(',')})`;
      }
    } else if (resource === 'withdrawals') {
      path = 'withdrawals?select=id,user_id,requested_diamonds,net_usdc_base_units,status,submitted_at,completed_at,verified_payout_signature';
      dateColumn = 'submitted_at'; userColumn = 'user_id';
      orderColumn = ['submitted_at','requested_diamonds','status'].includes(sort) ? sort : dateColumn;
    } else if (resource === 'payouts') {
      path = 'withdrawals?select=id,user_id,requested_diamonds,net_usdc_base_units,status,completed_at,verified_payout_signature,network_snapshot';
      dateColumn = 'completed_at'; userColumn = 'user_id';
      orderColumn = ['completed_at','requested_diamonds'].includes(sort) ? sort : dateColumn;
      path += '&status=eq.completed&verified_payout_signature=not.is.null';
    } else if (resource === 'referrals') {
      path = 'referral_commission_events?select=id,referrer_user_id,referred_user_id,eligible_source_diamonds,commission_rate_bps,commission_amount_fractional_units,settlement_status,earned_at,settled_at';
      dateColumn = 'earned_at'; userColumn = 'referrer_user_id'; statusColumn = 'settlement_status';
      orderColumn = ['earned_at','eligible_source_diamonds','commission_amount_fractional_units','settlement_status'].includes(sort) ? sort : dateColumn;
    } else if (resource === 'tasks') {
      path = 'social_task_submissions?select=id,task_id,user_id,x_username,status,reward_diamonds,submitted_at,reviewed_at,rejection_reason';
      dateColumn = 'submitted_at'; userColumn = 'user_id';
      orderColumn = ['submitted_at','status','reward_diamonds'].includes(sort) ? sort : dateColumn;
    } else if (resource === 'audit') {
      path = 'admin_operations_audit_events?select=id,source,actor_user_id,actor_role,action_type,target_type,target_id,reason,outcome,created_at';
      dateColumn = 'created_at'; userColumn = 'actor_user_id'; statusColumn = 'outcome';
      orderColumn = ['created_at','actor_role','action_type','source'].includes(sort) ? sort : dateColumn;
    }

    if (status !== 'all') {
      if (resource === 'subscriptions' && status === 'active') {
        path += `&status=eq.active&expires_at=gt.${encodeURIComponent(new Date().toISOString())}`;
      } else if (resource === 'subscriptions' && status === 'expired') {
        path += `&or=(status.eq.expired,and(status.eq.active,expires_at.lte.${encodeURIComponent(new Date().toISOString())}))`;
      } else path += `&${statusColumn}=eq.${encodeURIComponent(status)}`;
    }
    if (since) path += `&${dateColumn}=gte.${encodeURIComponent(since)}`;
    if (until) path += `&${dateColumn}=lte.${encodeURIComponent(until)}`;
    if (query) {
      const ids = await matchingUserIds(query);
      if (!ids?.length) return Response.json({ items: [], page, pageSize: size, hasMore: false }, { headers: noStoreHeaders() });
      if (resource === 'referrals') path += `&or=(referrer_user_id.in.(${ids.join(',')}),referred_user_id.in.(${ids.join(',')}))`;
      else path += `&${userColumn}=in.(${ids.join(',')})`;
    }
    path += `&order=${orderColumn}.${direction}&limit=${limit}&offset=${offset}`;
    const rows = await adminDb<Array<Record<string, unknown>>>(path);
    const hasMore = rows.length > size;
    const pageRows = rows.slice(0, size);
    const usernameRows = resource === 'referrals'
      ? pageRows.map((row) => ({ ...row, user_id: row.referrer_user_id as string | null }))
      : pageRows.map((row) => ({ ...row, user_id: row[userColumn] as string | null }));
    let withUsernames = await attachUsernames(usernameRows);
    if (resource === 'referrals') {
      const ids = [...new Set(pageRows.map((row) => row.referred_user_id).filter((id): id is string => typeof id === 'string' && uuid.test(id)))];
      if (ids.length) {
        const profiles = await adminDb<Array<{ user_id: string; username: string | null }>>(`profiles?select=user_id,username&user_id=in.(${ids.join(',')})`);
        const names = new Map(profiles.map((profile) => [profile.user_id, profile.username ?? 'No username']));
        withUsernames = withUsernames.map((row, index) => Object.assign(row, { referredUsername: names.get(String(pageRows[index].referred_user_id)) ?? 'Unknown user' }));
      }
    }
    const items = withUsernames.map((row) => {
      const raw = row as Record<string, unknown>;
      const { user_id, ...rest } = raw;
      const { verified_payout_signature, signature, ...safeRest } = rest;
      const result: Record<string, unknown> = { ...safeRest,
        ...(resource === 'payouts' ? { signatureSuffix: typeof verified_payout_signature === 'string' ? verified_payout_signature.slice(-8) : null } : {}),
        ...(resource === 'payments' ? { signature: typeof signature === 'string' ? signature.slice(0, 6) + '…' + signature.slice(-6) : null } : {}),
        ...(resource === 'audit' && raw.source === 'payment' ? { target_id: typeof raw.target_id === 'string' ? raw.target_id.slice(0, 6) + '…' + raw.target_id.slice(-6) : null } : {}),
      };
      if (resource === 'subscriptions' && result.status === 'active' && Date.parse(String(result.expires_at)) <= Date.now()) result.status = 'expired';
      return result;
    });
    return Response.json({ items, page, pageSize: size, hasMore }, { headers: noStoreHeaders() });
  } catch {
    return Response.json({ code: 'OPERATIONS_RECORDS_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() });
  }
}
