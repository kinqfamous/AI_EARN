import { runReferralSettlement } from '../../src/lib/referrals/settlement-worker.mjs';

export const config = { schedule: '0 * * * *' };

export default async function settleReferrals() {
  const result = await runReferralSettlement({
    supabaseUrl: process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  });
  console.log(JSON.stringify({ job: 'referral-settlement', ...result }));
  return Response.json({ ok: true, ...result });
}
