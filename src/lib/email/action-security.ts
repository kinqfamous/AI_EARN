import 'server-only';
import { createHash, createHmac } from 'node:crypto';
import { adminRpc } from '@/lib/admin/auth';

export function hashEmailActionToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export async function allowEmailAction(request: Request) {
  const secret = process.env.EMAIL_UNSUBSCRIBE_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) return false;
  const trustedIp = request.headers.get('x-nf-client-connection-ip') || request.headers.get('x-real-ip');
  const forwardedIp = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const ip = (trustedIp || forwardedIp || 'unknown').slice(0, 128);
  const ipHash = createHmac('sha256', secret).update(`email-action-rate:${ip}`).digest('hex');
  return adminRpc<boolean>('allow_email_action_attempt', { p_ip_hash: ipHash });
}
