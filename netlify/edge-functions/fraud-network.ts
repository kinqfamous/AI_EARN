import { networkEvidenceHeader, publicNetworkAddress, signNetworkEvidence, validNetworkKey } from '../../src/lib/fraud/network.ts';

declare const Netlify: { env: { get(name: string): string | undefined } };
type Context = { ip: string; next(request: Request): Promise<Response> };

export const config = { path: '/api/activity/heartbeat' };

export default function fraudNetwork(request: Request, context: Context) {
  const headers = new Headers(request.headers);
  headers.delete(networkEvidenceHeader);
  try {
    const key = Netlify.env.get('FRAUD_NETWORK_HMAC_KEY')?.trim() ?? '';
    const authorization = headers.get('authorization');
    if (Netlify.env.get('FRAUD_MONITORING_ENABLED') === 'true' && request.method === 'POST' && authorization && validNetworkKey(key)) {
      const address = publicNetworkAddress(context.ip, Netlify.env.get('FRAUD_NETWORK_EXCLUDED_CIDRS'));
      if (address) headers.set(networkEvidenceHeader, signNetworkEvidence(key, address, authorization));
    }
  } catch {
    // Collection failure leaves the existing activity request usable.
    console.warn('[fraud-monitoring] edge network evidence unavailable');
  }
  return context.next(new Request(request, { headers }));
}
