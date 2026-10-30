import test from 'node:test';
import assert from 'node:assert/strict';
import { canEnforceAccount, canStaffPerform, isMfaSatisfied, primaryAdminEmailMatches } from '../src/lib/admin/permissions.ts';

test('primary administrator email matching is case insensitive and trims whitespace', () => {
  assert.equal(primaryAdminEmailMatches(' Admin@Example.com ', 'admin@example.com'), true);
  assert.equal(primaryAdminEmailMatches('other@example.com', 'admin@example.com'), false);
  assert.equal(primaryAdminEmailMatches(null, 'admin@example.com'), false);
  assert.equal(primaryAdminEmailMatches('admin@example.com', ''), false);
});

test('a matching email alone is not a staff role or capability', () => {
  assert.equal(canStaffPerform(null, 'manage_roles'), false);
  assert.equal(canStaffPerform(undefined, 'view_users'), false);
});

test('moderator capabilities are restricted to monitoring and operations', () => {
  for (const capability of ['view_statistics', 'view_users', 'view_financial_records', 'review_payments', 'process_withdrawals', 'suspend_users', 'view_audit']) {
    assert.equal(canStaffPerform('moderator', capability), true, capability);
  }
  for (const capability of ['manage_roles', 'permanent_block', 'manual_rewards', 'subscription_corrections', 'financial_settings', 'reward_settings', 'maintenance', 'system_configuration']) {
    assert.equal(canStaffPerform('moderator', capability), false, capability);
  }
});

test('super administrator can perform privileged capabilities', () => {
  for (const capability of ['manage_roles', 'permanent_block', 'manual_rewards', 'financial_settings', 'maintenance']) {
    assert.equal(canStaffPerform('super_admin', capability), true, capability);
  }
});

test('moderators can suspend normal users, but cannot block or unblock', () => {
  assert.equal(canEnforceAccount('moderator', false, 'suspend', null, null), true);
  assert.equal(canEnforceAccount('moderator', false, 'block', null, null), false);
  assert.equal(canEnforceAccount('moderator', false, 'unblock', 'block', 'super_admin'), false);
});

test('staff accounts cannot be targeted by routine account enforcement', () => {
  assert.equal(canEnforceAccount('super_admin', true, 'suspend', null, null), false);
  assert.equal(canEnforceAccount('super_admin', true, 'block', null, null), false);
});

test('moderators cannot clear a permanent block or override a super-admin suspension', () => {
  assert.equal(canEnforceAccount('moderator', false, 'restore', 'block', 'super_admin'), false);
  assert.equal(canEnforceAccount('moderator', false, 'restore', 'suspend', 'super_admin'), false);
  assert.equal(canEnforceAccount('moderator', false, 'restore', 'suspend', 'moderator'), true);
});

test('MFA-gated operations require Supabase aal2', () => {
  assert.equal(isMfaSatisfied('aal2'), true);
  assert.equal(isMfaSatisfied('aal1'), false);
  assert.equal(isMfaSatisfied(null), false);
});
