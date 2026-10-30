import { supabasePublicApiConfig } from '@/lib/public-api';
export async function profileRpc<T>(request: Request, name: string, args: Record<string, unknown>): Promise<T | null> {
  const config = supabasePublicApiConfig(); const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!config.configured || !token) return null;
  const response = await fetch(`${config.supabaseUrl}/rest/v1/rpc/${name}`, { method: 'POST', headers: { apikey: config.serviceKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args), cache: 'no-store' });
  if (!response.ok) throw new Error('PROFILE_UPDATE_REJECTED');
  return response.json() as Promise<T>;
}
