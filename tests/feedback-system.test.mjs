import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateFeedbackInput } from '../src/lib/feedback/validation.ts';

const key = '11111111-1111-4111-8111-111111111111';
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('validates experience ratings and review length', () => {
  const base = { requestKey: key, category: 'experience', description: 'This has been a really useful experience.', rating: 5 };
  assert.equal(validateFeedbackInput(base)?.rating, 5);
  for (const rating of [0, 6, 2.5, '5']) assert.equal(validateFeedbackInput({ ...base, rating }), null);
  assert.equal(validateFeedbackInput({ ...base, description: 'Too short' }), null);
  assert.equal(validateFeedbackInput({ ...base, description: 'x'.repeat(1501) }), null);
});

test('validates feature suggestions and issue reports with optional affected area', () => {
  assert.equal(validateFeedbackInput({ requestKey: key, category: 'suggestion', description: 'Add keyboard shortcuts.', title: null })?.category, 'suggestion');
  assert.equal(validateFeedbackInput({ requestKey: key, category: 'issue', title: 'Chat does not load', description: 'The page stays blank.', affectedArea: 'Chat' })?.affectedArea, 'Chat');
  assert.equal(validateFeedbackInput({ requestKey: key, category: 'issue', title: 'Broken', description: 'It is broken.', affectedArea: 'Billing' }), null);
  assert.equal(validateFeedbackInput({ requestKey: key, category: 'issue', title: ' '.repeat(4), description: 'It is broken.' }), null);
  assert.equal(validateFeedbackInput({ requestKey: 'bad', category: 'suggestion', description: 'Good idea' }), null);
});

test('feedback database enforces private ownership, throttling, idempotency, admin authorization and audit', () => {
  const sql = read('../supabase/migrations/202611190002_private_feedback.sql');
  assert.match(sql, /enable row level security/);
  assert.match(sql, /for select to authenticated using \(auth\.uid\(\) = user_id\)/i);
  assert.match(sql, /grant select on public\.feedback_submissions to authenticated/i);
  assert.match(sql, /revoke all on public\.feedback_submissions from public, anon, authenticated/i);
  assert.match(sql, /unique \(user_id, request_key\)/i);
  assert.match(sql, /pg_advisory_xact_lock[\s\S]*count\(\*\)[\s\S]*>= 5/);
  assert.match(sql, /coalesce\(v_role,''\) <> 'super_admin'/g);
  assert.match(sql, /insert into public\.admin_audit_logs[\s\S]*'feedback_moderated'/i);
  assert.match(sql, /values \('feedback','feedback:'\|\|new\.id::text\)/i);
  assert.match(sql, /'feedback',case when v_role='super_admin'/i);
  assert.match(sql, /p_category in \('socialTasks','prediction','feedback'\) and v_role<>'super_admin'/i);
  assert.match(sql, /public_consent_at timestamptz,[\s\S]*published_at timestamptz/);
  assert.doesNotMatch(sql, /create\s+(or replace\s+)?view\s+public\./i);
});

test('private APIs require verified sessions and history is constrained by user id', () => {
  const userApi = read('../src/app/api/feedback/route.ts');
  const adminApi = read('../src/app/api/admin/feedback/route.ts');
  const settings = read('../src/components/FeedbackSettingsSection.tsx');
  const admin = read('../src/components/admin/FeedbackAdminPanel.tsx');
  const css = read('../src/app/globals.css');
  assert.match(userApi, /getVerifiedSession\(request\)/g);
  assert.match(userApi, /user_id=eq\.\$\{session\.userId\}/);
  assert.match(adminApi, /staff\.role !== 'super_admin'/);
  assert.match(settings, /My Feedback/);
  assert.match(settings, /aria-checked=\{rating === value\}/);
  assert.doesNotMatch(settings, /dangerouslySetInnerHTML|public.*publish/i);
  assert.match(admin, /internal note/i);
  assert.match(admin, /\/api\/admin\/feedback/);
  assert.match(css, /\.settings-column-right \.feedback-settings\{order:4\}/);
  assert.match(css, /@media\(max-width:540px\)\{\.feedback-category-tabs\{grid-template-columns:1fr\}/);
  assert.match(css, /\.dark-mode\{--page-bg:#090909;--surface:#141414/);
});
