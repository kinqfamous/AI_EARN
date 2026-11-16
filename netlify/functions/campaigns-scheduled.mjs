// Deadlines are enforced by each database operation. This hourly job only closes
// visible statuses and sends one notification per transition, in batches of 100.
export const config = { schedule: "0 * * * *" };
export default async function campaignsScheduled() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL,
    key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw Error("CAMPAIGN_SCHEDULER_CONFIG_MISSING");
  const endpoint = new URL("/rest/v1/rpc/earning_expire", url);
  if (
    endpoint.protocol !== "https:" &&
    !["localhost", "127.0.0.1"].includes(endpoint.hostname)
  )
    throw Error("CAMPAIGN_SCHEDULER_HTTPS_REQUIRED");
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: "{}",
    signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) throw Error(`CAMPAIGN_EXPIRY_FAILED_${response.status}`);
  const processed = await response.json();
  if (!Number.isInteger(processed) || processed < 0)
    throw Error("CAMPAIGN_EXPIRY_INVALID_RESULT");
  return Response.json({ processed });
}
