/** Retry an allowance read once with Supabase's refreshed session after auth rejects the current JWT. */
export async function fetchChatAllowanceWithSessionRecovery(
  fetcher: typeof fetch,
  token: string,
  refresh: () => Promise<{ access_token: string; user: { id: string } } | null>,
  expectedUserId: string,
  signal?: AbortSignal,
) {
  const send = (accessToken: string) => fetcher('/api/diamonds?section=chat', {
    cache: 'no-store', signal,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const response = await send(token);
  if (response.status !== 401) return response;
  const refreshed = await refresh();
  if (!refreshed?.access_token || refreshed.user.id !== expectedUserId) return response;
  return send(refreshed.access_token);
}
