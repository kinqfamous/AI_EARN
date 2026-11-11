import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('winner notifications are based on a committed credit and are database-idempotent', async () => {
  const [migration, claimRoute, scheduler] = await Promise.all([
    readFile(new URL('../supabase/migrations/202611110001_prediction_winner_notifications.sql', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/earn-more/claim/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/prediction-rounds-scheduled.mjs', import.meta.url), 'utf8'),
  ]);
  assert.match(migration, /create unique index if not exists user_notifications_source_key_unique/i);
  assert.match(migration, /ledger\.event_type = 'claim'/);
  assert.match(migration, /ledger\.available_delta = allocation\.amount/);
  assert.match(migration, /'You won ' \|\| allocation\.amount::text/);
  assert.match(migration, /on conflict \(source_key\).*do nothing/is);
  assert.match(migration, /'\/earn-more\/predict-number\?roundId='/);
  assert.match(migration, /revoke all on function public\.prediction_notify_claimed_winners\(\) from public, anon, authenticated/i);
  assert.match(migration, /grant execute on function public\.prediction_notify_claimed_winners\(\) to service_role/i);
  assert.match(claimRoute, /await gameRpc\('prediction_claim'/);
  assert.match(claimRoute, /await retryWinnerNotifications\(\)/);
  assert.match(claimRoute, /catch \{ console\.error/);
  assert.match(scheduler, /prediction_notify_claimed_winners/);
  assert.match(scheduler, /winner_notification_retry_pending/);
});

test('notification center remains user-scoped and winning notifications deep-link to a completed round', async () => {
  const [notificationsRoute, bell, resultsRoute, page] = await Promise.all([
    readFile(new URL('../src/app/api/notifications/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/NotificationBell.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/earn-more/results/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/EarnMorePage.tsx', import.meta.url), 'utf8'),
  ]);
  assert.match(notificationsRoute, /recipient_user_id=eq\.\$\{userId\}/);
  assert.match(notificationsRoute, /id=eq\.\$\{body\.id\}&recipient_user_id=eq\.\$\{userId\}/);
  assert.match(notificationsRoute, /notification_type=in\.\(payment,prediction_winner\)/);
  assert.match(notificationsRoute, /action_url/);
  assert.match(bell, /await markRead\(item\)/);
  assert.match(bell, /router\.push\(item\.action_url\)/);
  assert.match(bell, /predictionRoundPath\.test\(item\.action_url\)/);
  assert.match(resultsRoute, /id=eq\.\$\{roundId\}&status=eq\.completed/);
  assert.match(page, /if \(roundId\) query\.set\('roundId', roundId\)/);
  assert.match(page, /setExpandedResult\(roundId\)/);
  assert.match(page, /prediction-result-\$\{result\.id\}/);
});
