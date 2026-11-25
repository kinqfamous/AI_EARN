import test from 'node:test';
import assert from 'node:assert/strict';
import { isOperationsReportingEnabled } from '../src/lib/admin/operations-reporting.ts';

test('operations reporting fails closed for shared-database deploy previews', () => {
  for (const CONTEXT of ['deploy-preview', 'branch-deploy', 'dev']) {
    assert.equal(isOperationsReportingEnabled({ CONTEXT, SUPABASE_URL: 'https://shared-prod.supabase.co', AI_EARN_OPERATIONS_REPORTING_ENABLED: 'true' }), false);
  }
  assert.equal(isOperationsReportingEnabled({ SUPABASE_URL: 'https://shared-prod.supabase.co' }), false);
});

test('production reporting requires an explicit runtime enable flag', () => {
  assert.equal(isOperationsReportingEnabled({ CONTEXT: 'production', SUPABASE_URL: 'https://prod.supabase.co' }), false);
  assert.equal(isOperationsReportingEnabled({ CONTEXT: 'production', SUPABASE_URL: 'https://prod.supabase.co', AI_EARN_OPERATIONS_REPORTING_ENABLED: 'true' }), true);
});

test('Netlify functions use the build deploy context when runtime CONTEXT is absent', () => {
  const env = { SUPABASE_URL: 'https://shared-prod.supabase.co', AI_EARN_OPERATIONS_REPORTING_ENABLED: 'true' };
  assert.equal(isOperationsReportingEnabled(env, 'production'), true);
  assert.equal(isOperationsReportingEnabled(env, 'deploy-preview'), false);
  assert.equal(isOperationsReportingEnabled({ ...env, CONTEXT: 'production' }, 'branch-deploy'), false);
  assert.equal(isOperationsReportingEnabled({ ...env, CONTEXT: 'dev' }, 'production'), false);
  assert.equal(isOperationsReportingEnabled({ ...env, AI_EARN_OPERATIONS_REPORTING_ENABLED: 'false' }, 'production'), false);
});

test('local development can report only to loopback Supabase', () => {
  assert.equal(isOperationsReportingEnabled({ SUPABASE_URL: 'http://127.0.0.1:54321' }), true);
  assert.equal(isOperationsReportingEnabled({ SUPABASE_URL: 'http://localhost:54321' }), true);
  assert.equal(isOperationsReportingEnabled({ SUPABASE_URL: 'http://local-supabase.test:54321' }), false);
});
