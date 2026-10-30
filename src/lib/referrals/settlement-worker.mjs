export function previousCompletedUtcDate(now = new Date()) {
  const instant = new Date(now);
  if (!Number.isFinite(instant.getTime())) throw new TypeError('Invalid settlement clock');
  instant.setUTCDate(instant.getUTCDate() - 1);
  return instant.toISOString().slice(0, 10);
}

export async function runReferralSettlement({
  supabaseUrl,
  serviceRoleKey,
  now = new Date(),
  fetchImpl = fetch,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = 3,
  timeoutMs = 5_000,
}) {
  const baseUrl = typeof supabaseUrl === 'string' ? supabaseUrl.trim().replace(/\/$/, '') : '';
  const key = typeof serviceRoleKey === 'string' ? serviceRoleKey.trim() : '';
  if (!baseUrl || !key) throw new Error('Referral settlement requires Supabase URL and service role key');
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 5) throw new RangeError('Invalid settlement retry count');

  const settlementDate = previousCompletedUtcDate(now);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}/rest/v1/rpc/settle_referral_rewards`, {
        method: 'POST',
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ p_settlement_date: settlementDate }),
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response.ok) {
        const error = new Error(`Referral settlement RPC returned HTTP ${response.status}`);
        if (response.status < 500 && response.status !== 429) throw error;
        if (attempt === attempts) throw error;
      } else {
        const processedReferrers = await response.json();
        if (!Number.isSafeInteger(processedReferrers) || processedReferrers < 0) {
          throw new Error('Referral settlement RPC returned an invalid result');
        }
        return { settlementDate, processedReferrers, attempt };
      }
    } catch (error) {
      if (error instanceof Error && /HTTP 4\d\d/.test(error.message) && !/HTTP 429/.test(error.message)) throw error;
    } finally {
      clearTimeout(timeout);
    }
    if (attempt < attempts) await sleepImpl(250 * (2 ** (attempt - 1)));
  }
  throw new Error(`Referral settlement failed after ${attempts} attempts`);
}
