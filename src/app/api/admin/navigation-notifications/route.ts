import { adminDb, adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';

type NotificationCategory = 'withdrawals' | 'payments' | 'socialTasks' | 'prediction' | 'communityTasks' | 'fraud' | 'feedback';
type Counts = { withdrawals: number; payments: number; socialTasks: number; prediction: number; communityTasks: number; fraud: number; feedback: number };
const emptyCounts: Counts = { withdrawals: 0, payments: 0, socialTasks: 0, prediction: 0, communityTasks: 0, fraud: 0, feedback: 0 };
const headers = noStoreHeaders();

async function availableCategories(userId: string, role: string): Promise<Set<NotificationCategory>> {
  const available = new Set<NotificationCategory>(['payments','communityTasks','fraud']);
  if (role === 'super_admin') { available.add('socialTasks'); available.add('prediction'); available.add('feedback'); }
  try {
    const grants = await adminDb<Array<{ can_review: boolean }>>(
      `withdrawal_admins?select=can_review&user_id=eq.${userId}&limit=1`,
    );
    if (grants[0]?.can_review) available.add('withdrawals');
  } catch { /* Fail closed for withdrawal visibility if its grant cannot be checked. */ }
  return available;
}

async function readCounts(userId: string): Promise<Counts> {
  const [counts, fraud] = await Promise.all([
    adminRpc<Counts>('admin_navigation_notification_counts', { p_actor_id: userId }),
    adminRpc<number>('fraud_notification_counts', { p_actor_id: userId }).catch(() => 0),
  ]);
  return { ...counts, fraud }; // Monitoring outages cannot break existing notification categories.
}

export async function GET(request: Request) {
  const staff = await getManagementContext(request);
  if (!staff) return Response.json({ code: 'ADMIN_REQUIRED' }, { status: 403, headers });
  try {
    const [counts, available] = await Promise.all([
      readCounts(staff.userId),
      availableCategories(staff.userId, staff.role),
    ]);
    for (const category of Object.keys(emptyCounts) as NotificationCategory[]) {
      if (!available.has(category)) counts[category] = 0;
    }
    return Response.json({ counts }, { headers });
  } catch { return Response.json({ code: 'ADMIN_NOTIFICATIONS_UNAVAILABLE' }, { status: 503, headers }); }
}

export async function POST(request: Request) {
  const staff = await getManagementContext(request);
  if (!staff) return Response.json({ code: 'ADMIN_REQUIRED' }, { status: 403, headers });
  const body = await request.json().catch(() => null) as { category?: unknown } | null;
  const category = body?.category;
  if (typeof category !== 'string' || !Object.hasOwn(emptyCounts, category)) {
    return Response.json({ code: 'INVALID_NOTIFICATION_CATEGORY' }, { status: 400, headers });
  }
  try {
    const available = await availableCategories(staff.userId, staff.role);
    if (!available.has(category as NotificationCategory)) {
      return Response.json({ code: 'NOTIFICATION_ACCESS_DENIED' }, { status: 403, headers });
    }
    if (category === 'fraud') return Response.json({ counts: await readCounts(staff.userId) }, { headers });
    const counts = await adminRpc<Counts>('admin_mark_navigation_notifications_read', {
      p_actor_id: staff.userId,
      p_category: category,
    });
    counts.fraud = await adminRpc<number>('fraud_notification_counts', { p_actor_id: staff.userId }).catch(() => 0);
    for (const key of Object.keys(emptyCounts) as NotificationCategory[]) {
      if (!available.has(key)) counts[key] = 0;
    }
    return Response.json({ counts }, { headers });
  } catch { return Response.json({ code: 'ADMIN_NOTIFICATIONS_UNAVAILABLE' }, { status: 503, headers }); }
}
