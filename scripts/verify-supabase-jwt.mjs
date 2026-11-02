import { createPublicKey, verify } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function decodePart(value) {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

export function verifyJwtWithJwks(token, jwks, expectedProjectRef, nowSeconds = Math.floor(Date.now() / 1000)) {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) throw new Error('Input is not a compact JWT.');
  const header = decodePart(parts[0]);
  const claims = decodePart(parts[1]);
  if (header.alg !== 'ES256' || typeof header.kid !== 'string') {
    throw new Error('The token is not an ES256 JWT with a key ID.');
  }
  const key = jwks?.keys?.find((candidate) => candidate.kid === header.kid && candidate.kty === 'EC' && candidate.crv === 'P-256');
  if (!key) {
    return {
      kid: header.kid, alg: header.alg, keyFound: false, signatureValid: false,
      tokenProjectRef: typeof claims.ref === 'string' ? claims.ref : null,
      projectMatches: typeof claims.ref === 'string' ? claims.ref === expectedProjectRef : null,
      issuerHost: issuerHost(claims.iss), expired: typeof claims.exp === 'number' ? claims.exp <= nowSeconds : null,
    };
  }
  const publicKey = createPublicKey({ key, format: 'jwk' });
  const signatureValid = verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), {
    key: publicKey, dsaEncoding: 'ieee-p1363',
  }, Buffer.from(parts[2], 'base64url'));
  return {
    kid: header.kid, alg: header.alg, keyFound: true, signatureValid,
    tokenProjectRef: typeof claims.ref === 'string' ? claims.ref : null,
    projectMatches: typeof claims.ref === 'string' ? claims.ref === expectedProjectRef : null,
    issuerHost: issuerHost(claims.iss), expired: typeof claims.exp === 'number' ? claims.exp <= nowSeconds : null,
  };
}

function issuerHost(issuer) {
  if (typeof issuer !== 'string') return null;
  try { return new URL(issuer).hostname; } catch { return null; }
}

function validProjectUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || !/^([a-z0-9-]+\.)?supabase\.(co|in)$/i.test(url.hostname)) {
    throw new Error('Pass the HTTPS URL of the Supabase project (no credentials or path).');
  }
  return url.origin;
}

async function main() {
  const suppliedUrl = process.argv[2];
  if (!suppliedUrl) throw new Error('Usage: node scripts/verify-supabase-jwt.mjs https://<project-ref>.supabase.co; provide the token on stdin, never as an argument.');
  const origin = validProjectUrl(suppliedUrl);
  const projectRef = new URL(origin).hostname.split('.')[0];
  const token = await new Promise((resolve, reject) => {
    let input = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { input += chunk; });
    process.stdin.on('end', () => resolve(input.trim()));
    process.stdin.on('error', reject);
  });
  if (!token) throw new Error('No token was provided on standard input.');
  const response = await fetch(`${origin}/auth/v1/.well-known/jwks.json`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`JWKS request failed with HTTP ${response.status}.`);
  const jwks = await response.json();
  const result = verifyJwtWithJwks(token, jwks, projectRef);
  // Never print the token, signature, session ID, user ID, or full claims.
  process.stdout.write(`${JSON.stringify({ expectedProjectRef: projectRef, ...result })}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'JWT verification failed.'}\n`);
    process.exitCode = 1;
  });
}
