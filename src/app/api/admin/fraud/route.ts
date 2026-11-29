import { adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';
import { fraudUserId } from '@/lib/fraud/core';
import { inspectFraud } from '@/lib/fraud/server';
import { fraudMonitoringSettings } from '@/lib/fraud/automatic';
import { fraudFailure } from '@/lib/fraud/diagnostics';
import { requestCorrelationId } from '@/lib/supabase/server-auth';

export const dynamic = 'force-dynamic';
const headers = noStoreHeaders();

export async function GET(request: Request) {
  const startedAt = Date.now(), requestId = requestCorrelationId(request);
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'ADMIN_REQUIRED' }, { status: 403, headers });
  try {
    const query = new URL(request.url).searchParams;
    const id = query.get('caseId');
    if (id && !fraudUserId.test(id)) return Response.json({ code: 'INVALID_CASE' }, { status: 400, headers });
    if (!id) {
      const rawPage = query.get('page') ?? '0';
      if (!/^\d{1,7}$/.test(rawPage)) return Response.json({ code: 'INVALID_PAGE' }, { status: 400, headers });
      const page = Number(rawPage);
      if (!Number.isSafeInteger(page) || page > 1_000_000) return Response.json({ code: 'INVALID_PAGE' }, { status: 400, headers });
      const type = query.get('type');
      const rpc = type === 'shared_ip' ? 'fraud_shared_ip_page'
        : type === 'rule' ? 'fraud_independent_page' : 'fraud_dashboard_page';
      const dashboard = await adminRpc<Record<string, unknown>>(rpc, { p_actor_id: context.userId, p_page: page });
      const { enabled, key, windowHours } = fraudMonitoringSettings();
      return Response.json({ ...dashboard, ...(context.role === 'super_admin' && {
        monitoring: { enabled, networkConfigured: /^[0-9a-f]{64}$/i.test(key) && windowHours !== null, windowHours },
      }) }, { headers });
    }
    const accountPage = query.get('accountPage') ?? '0';
    if (!/^\d{1,7}$/.test(accountPage) || Number(accountPage) > 1_000_000) {
      return Response.json({ code: 'INVALID_PAGE' }, { status: 400, headers });
    }
    return Response.json(await adminRpc('fraud_case_details', {
      p_actor_id: context.userId, p_case_id: id, p_account_page: Number(accountPage),
    }), { headers });
  } catch (error) { return Response.json(fraudFailure(error, 'dashboard', requestId, startedAt), { status: 503, headers }); }
}

export async function POST(request: Request) {
  const startedAt = Date.now(), requestId = requestCorrelationId(request);
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'ADMIN_REQUIRED' }, { status: 403, headers });
  if (Number(request.headers.get('content-length')) > 8000) return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers });
  const raw = await request.text();
  if (raw.length > 8000) return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers });
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error(); }
  catch { return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers }); }
  try {
    if (body.action === 'inspect' && typeof body.userId === 'string' && fraudUserId.test(body.userId)) {
      // Configuration/scanning is primary-admin only; investigators review existing cases.
      if (context.role !== 'super_admin') return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
      return Response.json(await inspectFraud(body.userId, context.userId), { headers });
    }
    if (body.action === 'compare' && typeof body.firstUserId === 'string' && fraudUserId.test(body.firstUserId)
      && typeof body.secondUserId === 'string' && fraudUserId.test(body.secondUserId)
      && body.firstUserId.toLowerCase() !== body.secondUserId.toLowerCase()) {
      if (context.role !== 'super_admin') return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
      return Response.json(await adminRpc('fraud_compare_accounts', {
        p_actor_id: context.userId, p_first: body.firstUserId, p_second: body.secondUserId,
      }), { headers });
    }
    if (body.action === 'scan_batch' && (body.after == null || typeof body.after === 'string' && fraudUserId.test(body.after))) {
      if (context.role !== 'super_admin') return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
      const users = await adminRpc<Array<{ user_id: string }>>('fraud_account_batch', {
        p_actor_id: context.userId, p_after: body.after || null, p_limit: 25,
      });
      let inspected = 0, ruleMatches = 0, newRuleAlerts = 0, ruleErrors = 0, missingRuleCoverage = 0;
      for (const row of users) {
        if (!fraudUserId.test(row.user_id)) throw new Error('Invalid account batch result');
        const { result } = await inspectFraud(row.user_id, context.userId);
        if (result.rules) {
          ruleMatches += result.rules.matches;
          newRuleAlerts += result.rules.alerts;
          ruleErrors += result.rules.errors.length;
        } else missingRuleCoverage++;
        inspected++;
      }
      return Response.json({ inspected, ruleMatches, newRuleAlerts, ruleErrors, missingRuleCoverage, lastUserId: users.at(-1)?.user_id ?? body.after ?? null, done: users.length < 25 }, { headers });
    }
    if (body.action === 'review' && typeof body.caseId === 'string' && fraudUserId.test(body.caseId)
      && typeof body.status === 'string' && ['under_review', 'dismissed', 'escalated', 'resolved'].includes(body.status)
      && typeof body.note === 'string' && body.note.trim().length >= 8 && body.note.length <= 2000
      && Number.isSafeInteger(body.expectedVersion)) {
      return Response.json(await adminRpc('fraud_review_case', { p_actor_id: context.userId, p_case_id: body.caseId,
        p_status: body.status, p_note: body.note.trim(), p_expected_version: body.expectedVersion }), { headers });
    }
    if (body.action === 'assign' && typeof body.caseId === 'string' && fraudUserId.test(body.caseId)
      && typeof body.reviewerId === 'string' && fraudUserId.test(body.reviewerId)
      && typeof body.note === 'string' && body.note.trim().length >= 8 && body.note.length <= 2000
      && Number.isSafeInteger(body.expectedVersion)) {
      if (context.role !== 'super_admin') return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
      return Response.json(await adminRpc('fraud_assign_case', { p_actor_id: context.userId, p_case_id: body.caseId,
        p_reviewer_id: body.reviewerId, p_note: body.note.trim(), p_expected_version: body.expectedVersion }), { headers });
    }
    return Response.json({ code: 'INVALID_MONITORING_ACTION' }, { status: 400, headers });
  } catch (error) {
    const operation = ['inspect', 'compare', 'review', 'assign', 'scan_batch'].includes(String(body.action)) ? String(body.action) : 'unknown';
    return Response.json(fraudFailure(error, operation, requestId, startedAt), { status: 503, headers });
  }
}
