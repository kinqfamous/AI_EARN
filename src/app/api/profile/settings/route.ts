import { adminDb, getVerifiedSession } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };
const walletPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
type AccountSettings = {
  solana_wallet_address: string;
  product_notifications: boolean;
  email_updates: boolean;
};

export async function GET(request: Request) {
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  try {
    const rows = await adminDb<AccountSettings[]>(
      `account_settings?select=solana_wallet_address,product_notifications,email_updates&user_id=eq.${session.userId}&limit=1`,
    );
    const settings = rows[0];
    return Response.json(settings ? {
      walletAddress: settings.solana_wallet_address,
      productNotifications: settings.product_notifications,
      emailUpdates: settings.email_updates,
    } : { walletAddress: '', productNotifications: true, emailUpdates: true }, { headers });
  } catch {
    return Response.json({ code: 'SETTINGS_UNAVAILABLE', message: 'Account settings could not be loaded.' }, { status: 503, headers });
  }
}

export async function PUT(request: Request) {
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  let body: Partial<{ walletAddress: unknown; productNotifications: unknown; emailUpdates: unknown }>;
  try { body = await request.json(); }
  catch { return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers }); }

  const walletAddress = typeof body.walletAddress === 'string' ? body.walletAddress.trim() : null;
  if (walletAddress === null || (walletAddress !== '' && !walletPattern.test(walletAddress)) ||
      typeof body.productNotifications !== 'boolean' || typeof body.emailUpdates !== 'boolean') {
    return Response.json({ code: 'INVALID_SETTINGS', message: 'Enter a valid Solana wallet address and select both notification preferences.' }, { status: 400, headers });
  }

  const settings: AccountSettings = {
    solana_wallet_address: walletAddress,
    product_notifications: body.productNotifications,
    email_updates: body.emailUpdates,
  };
  try {
    await adminDb('account_settings?on_conflict=user_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ user_id: session.userId, ...settings, updated_at: new Date().toISOString() }),
    });
    return Response.json({ walletAddress, productNotifications: settings.product_notifications, emailUpdates: settings.email_updates }, { headers });
  } catch {
    return Response.json({ code: 'SETTINGS_SAVE_FAILED', message: 'Account settings could not be saved. Please try again.' }, { status: 503, headers });
  }
}
