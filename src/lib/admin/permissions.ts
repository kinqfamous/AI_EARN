export type StaffRole = 'super_admin' | 'moderator';
export type StaffCapability =
  | 'view_statistics' | 'view_users' | 'view_financial_records' | 'review_payments'
  | 'process_withdrawals' | 'suspend_users' | 'view_audit' | 'manage_roles'
  | 'permanent_block' | 'manual_rewards' | 'subscription_corrections'
  | 'financial_settings' | 'reward_settings' | 'maintenance' | 'system_configuration';

const moderatorCapabilities = new Set<StaffCapability>([
  'view_statistics', 'view_users', 'view_financial_records', 'review_payments',
  'process_withdrawals', 'suspend_users', 'view_audit',
]);

export function primaryAdminEmailMatches(verifiedEmail: string | null | undefined, configuredEmail: string | null | undefined): boolean {
  const verified = verifiedEmail?.trim().toLowerCase();
  const configured = configuredEmail?.trim().toLowerCase();
  return Boolean(verified && configured && verified === configured);
}

export function canStaffPerform(role: StaffRole | null | undefined, capability: StaffCapability): boolean {
  if (role === 'super_admin') return true;
  return role === 'moderator' && moderatorCapabilities.has(capability);
}

export function canEnforceAccount(actorRole: StaffRole, targetIsStaff: boolean, action: 'suspend' | 'restore' | 'block' | 'unblock', latestAction: string | null, latestActorRole: StaffRole | null): boolean {
  if (targetIsStaff) return false;
  if ((action === 'block' || action === 'unblock') && actorRole !== 'super_admin') return false;
  if (actorRole === 'moderator' && (latestAction === 'block' || (action === 'restore' && latestAction === 'suspend' && latestActorRole !== 'moderator'))) return false;
  return true;
}

export function isMfaSatisfied(aal: string | null | undefined): boolean { return aal === 'aal2'; }
