import type { AdminNotificationCounts } from '@/hooks/useAdminNavigationNotifications';

export function AdminNavBadge({ href, counts }: { href: string; counts: AdminNotificationCounts }) {
  const category = href.endsWith('/fraud') ? 'fraud' : href.endsWith('/withdrawals') ? 'withdrawals'
    : href.endsWith('/payments') ? 'payments'
      : href.endsWith('/social-tasks') ? 'socialTasks'
      : (href.endsWith('/prediction') || href.endsWith('/games-staking')) ? 'prediction' : href.endsWith('/community-tasks') ? 'communityTasks' : href.endsWith('/feedback') ? 'feedback' : null;
  const count = category ? counts[category] : 0;
  if (!count) return null;
  const section = category === 'fraud' ? 'Fraud Detection' : category === 'communityTasks' ? 'Community Tasks' : category === 'socialTasks' ? 'AI EARN Tasks & Quests' : category === 'withdrawals' ? 'Withdrawals'
    : category === 'prediction' ? 'Prediction Game' : category === 'feedback' ? 'Feedback' : 'Payments';
  return <span className="admin-nav-badge" aria-label={`${count} unread ${section.toLowerCase()} notifications`}>
    {count > 99 ? '99+' : count}
  </span>;
}
