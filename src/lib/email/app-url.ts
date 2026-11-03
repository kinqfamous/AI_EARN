/** Builds absolute links embedded in email from the app's canonical origin. */
export function emailAppUrl(path: string) {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (!configured) throw new Error('NEXT_PUBLIC_APP_URL is required for email links');
  const base = new URL(configured);
  if (base.protocol !== 'https:' && base.hostname !== 'localhost' && base.hostname !== '127.0.0.1') {
    throw new Error('NEXT_PUBLIC_APP_URL must use HTTPS outside local development');
  }
  if (!path.startsWith('/') || path.startsWith('//')) throw new Error('Email paths must be relative to the app origin');
  return new URL(path, base.origin).toString();
}
