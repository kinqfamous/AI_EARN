import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('terms are required and recorded at signup only, with no login or account-time gate', () => {
  const migration = readFileSync(path.join(root, 'supabase/migrations/202610300020_versioned_terms_acceptance.sql'), 'utf8');
  const signup = readFileSync(path.join(root, 'src/lib/supabase/auth.ts'), 'utf8');
  const app = readFileSync(path.join(root, 'src/components/App.tsx'), 'utf8');
  const auth = readFileSync(path.join(root, 'src/lib/admin/auth.ts'), 'utf8');
  const chat = readFileSync(path.join(root, 'src/app/api/chat/route.ts'), 'utf8');
  const referral = readFileSync(path.join(root, 'src/app/api/referrals/attribute/route.ts'), 'utf8');
  assert.match(migration, /after insert on auth\.users/i);
  assert.match(migration, /raw_user_meta_data->>'terms_version' is distinct from '2026-10-30'/i);
  assert.match(migration, /raw_user_meta_data->>'terms_accepted' is distinct from 'true'/i);
  assert.match(migration, /raise exception[^;]*Terms & Conditions acceptance is required/i);
  assert.match(migration, /insert into public\.terms_acceptances\(user_id, terms_version, accepted_at, acceptance_method\)/i);
  assert.match(signup, /terms_version: CURRENT_TERMS_VERSION, terms_accepted: 'true'/);
  assert.match(app, /register && <div className="signup-terms"/);
  assert.match(app, /I agree to the Terms &amp; Conditions\./);
  assert.doesNotMatch(app, /I agree to the current Terms &amp; Conditions \(optional\)/);
  assert.doesNotMatch(app, /TermsAcceptanceGate|termsGateStatus|api\/terms\/acceptance/);
  assert.doesNotMatch(auth, /getTermsAcceptanceBlockResponse|TERMS_ACCEPTANCE_REQUIRED/);
  assert.doesNotMatch(chat, /getTermsAcceptanceBlockResponse/);
  assert.doesNotMatch(referral, /getTermsAcceptanceBlockResponse/);
});
