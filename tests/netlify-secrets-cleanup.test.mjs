import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeLocalEnvArtifact } from '../netlify/plugins/remove-local-env-artifacts/index.mjs';

test('removes only the local env file staged inside the Next.js server handler', () => {
  const root = mkdtempSync(join(tmpdir(), 'aiearn-netlify-secrets-'));
  const handler = join(root, '.netlify', 'functions-internal', '___netlify-server-handler');
  const localEnv = join(handler, '.env.local');
  const otherEnv = join(handler, '.env.production');
  const sourceEnv = join(root, '.env.local');
  try {
    mkdirSync(handler, { recursive: true });
    writeFileSync(localEnv, 'PRIVATE_TEST_VALUE=not-a-real-secret');
    writeFileSync(otherEnv, 'SERVER_ENV=kept');
    writeFileSync(sourceEnv, 'LOCAL_ENV=kept');

    assert.equal(removeLocalEnvArtifact(root), true);
    assert.equal(removeLocalEnvArtifact(root), false);
    assert.throws(() => readFileSync(localEnv));
    assert.equal(readFileSync(otherEnv, 'utf8'), 'SERVER_ENV=kept');
    assert.equal(readFileSync(sourceEnv, 'utf8'), 'LOCAL_ENV=kept');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('environment example keeps secret-named settings blank', () => {
  const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  for (const [index, line] of example.split(/\r?\n/).entries()) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (!match || !/(KEY|SECRET|TOKEN|PASSWORD|PRIVATE|CREDENTIAL|ADMIN_EMAIL)/i.test(match[1])) continue;
    assert.equal(match[2].trim(), '', `secret-like setting ${match[1]} must have no example value on line ${index + 1}`);
  }
});
