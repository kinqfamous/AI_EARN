const encoder = new TextEncoder();

/** Compare fixed-size digests so token length and first differing byte do not short-circuit. */
export async function verifySchedulerRequest(request, expectedSecret) {
  if (!expectedSecret || expectedSecret.length < 32) return false;
  const authorization = request.headers.get('authorization') ?? '';
  const match = /^Bearer ([^\s]+)$/.exec(authorization);
  if (!match) return false;

  const [provided, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(match[1])),
    crypto.subtle.digest('SHA-256', encoder.encode(expectedSecret)),
  ]);
  const providedBytes = new Uint8Array(provided);
  const expectedBytes = new Uint8Array(expected);
  let difference = 0;
  for (let index = 0; index < expectedBytes.length; index++) difference |= providedBytes[index] ^ expectedBytes[index];
  return difference === 0;
}
