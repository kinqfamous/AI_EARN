import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const host = process.env.PGHOST || '127.0.0.1';
const port = process.env.PGPORT || '54322';
if (!['127.0.0.1', 'localhost', '::1'].includes(host) || port !== '54322') {
  throw new Error('Prediction migration validation is restricted to the local Supabase database on port 54322');
}
const migration = readFileSync('supabase/migrations/202611080001_predict_number.sql', 'utf8');
let tests = readFileSync('tests/sql/prediction_game.sql', 'utf8');
tests = tests.replace(/\\set ON_ERROR_STOP on\s*\nbegin;\s*\n/, '').replace(/\s*rollback;\s*$/, '');
const directory = mkdtempSync(join(tmpdir(), 'prediction-validation-'));
const file = join(directory, 'validate.sql');
try {
  writeFileSync(file, `\\set ON_ERROR_STOP on\nbegin;\n${migration}\n${tests}\nrollback;\n`);
  const run = spawnSync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-f', file], {
    env: { ...process.env, PGHOST: host, PGPORT: port }, encoding: 'utf8', timeout: 120000,
  });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  if (run.error) throw run.error;
  if (run.status !== 0) process.exitCode = run.status || 1;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
