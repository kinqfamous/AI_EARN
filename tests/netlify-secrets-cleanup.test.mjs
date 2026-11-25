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
