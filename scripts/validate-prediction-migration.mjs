import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// This opt-in command only targets the explicitly selected local Supabase
// instance. Never honor DATABASE_URL, service files, or caller-selected hosts.
if (process.env.PREDICTION_TEST_TARGET !== 'disposable-local-supabase') {
  throw new Error('Set PREDICTION_TEST_TARGET=disposable-local-supabase only for an isolated local Supabase instance');
}
if (process.env.DATABASE_URL || process.env.PGSERVICE || process.env.PGSERVICEFILE) {
  throw new Error('Unset DATABASE_URL and PostgreSQL service-file settings before migration validation');
}
const host = '127.0.0.1';
const port = '54322';
const database = 'postgres';
const user = 'postgres';
const migrations = readdirSync('supabase/migrations')
  .filter((file) => /^20261108000[1-5]_.*\.sql$/.test(file) || /^202611110001_.*\.sql$/.test(file))
  .sort();
const requiredMigrations = [
  '202611080001_', '202611080002_', '202611080003_', '202611080004_', '202611080005_', '202611110001_',
];
if (migrations.length !== requiredMigrations.length || migrations.some((file, index) => !file.startsWith(requiredMigrations[index]))) {
  throw new Error('Required prediction migrations 202611080001 through 202611080005 and 202611110001 are missing or out of order');
}

const tests = readFileSync('tests/sql/prediction_game.sql', 'utf8')
  .replace(/^\\set ON_ERROR_STOP on\s*$/mi, '')
  .replace(/^begin;\s*$/mi, '')
  .replace(/\s*rollback;\s*$/i, '');
const directory = mkdtempSync(join(tmpdir(), 'prediction-validation-'));
const file = join(directory, 'validate.sql');
const migrationSql = migrations.map((migration) => readFileSync(join('supabase/migrations', migration), 'utf8')).join('\n');
try {
  writeFileSync(file, `\\set ON_ERROR_STOP on\nbegin;\n${migrationSql}\n${tests}\nrollback;\n`);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, PGHOST: host, PGPORT: port, PGDATABASE: database, PGUSER: user, PGCONNECT_TIMEOUT: '3' };
  const run = spawnSync('psql', ['-X', '-h', host, '-p', port, '-U', user, '-d', database, '-v', 'ON_ERROR_STOP=1', '-f', file], {
    env, encoding: 'utf8', timeout: 120000,
  });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  if (run.error) throw run.error;
  if (run.status !== 0) process.exitCode = run.status || 1;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
