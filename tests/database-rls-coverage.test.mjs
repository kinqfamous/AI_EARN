import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

test('every public table created by migrations has RLS enabled', async () => {
  const directory = new URL('../supabase/migrations/', import.meta.url);
  const migrations = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  const sql = (await Promise.all(migrations.map((name) => readFile(new URL(name, directory), 'utf8')))).join('\n');
  const tables = [...sql.matchAll(/create table if not exists public\.([a-z_]+)/gi)].map((match) => match[1]);
  const enabled = new Set([...sql.matchAll(/alter table public\.([a-z_]+) enable row level security/gi)].map((match) => match[1]));
  assert.deepEqual(tables.filter((table) => !enabled.has(table)), []);
  const lock = await readFile(new URL('../supabase/migrations/202611010007_lock_membership_plan_writes.sql', import.meta.url), 'utf8');
  assert.match(lock, /revoke all on table public\.membership_plans from public, anon, authenticated/i);
});
