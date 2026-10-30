/** Defense-in-depth CSRF check for state-changing browser requests. */
export function isAllowedMutationOrigin(requestUrl: string, originHeader: string | null): boolean {
  // API clients that authenticate with an explicit bearer token may omit Origin.
  // Browsers include it on cross-origin POST/PUT/PATCH/DELETE requests.
  if (originHeader === null) return true;
  if (originHeader === 'null') return false;
  try {
    const origin = new URL(originHeader);
    const request = new URL(requestUrl);
    return origin.origin === request.origin && (origin.protocol === 'https:' || origin.hostname === 'localhost' || origin.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}
