import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const originalResolve = Module._resolveFilename;
const originalLoad = Module._load;
const originalTsLoader = require.extensions['.ts'];
const userId = '11111111-1111-4111-8111-111111111111';
const conversationId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const assistantMessageId = '44444444-4444-4444-8444-444444444444';

test('concurrent identical chat requests invoke the AI provider once', async (t) => {
  let providerCalls = 0;
  let reservationCreated = false;
  class FakeGoogleGenAI {
    constructor() {
      this.models = {
        generateContentStream: async () => {
          providerCalls += 1;
          return (async function* () { yield { text: 'A single answer.' }; })();
        },
      };
    }
  }

  Module._resolveFilename = function (specifier, ...args) {
    return originalResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args);
  };
  Module._load = function (specifier, ...args) {
    if (specifier === 'server-only') return {};
    if (specifier === '@google/genai') return { GoogleGenAI: FakeGoogleGenAI };
    return originalLoad.call(this, specifier, ...args);
  };
  require.extensions['.ts'] = (module, filename) => {
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    module._compile(compiled.outputText, filename);
  };
  process.env.SUPABASE_URL = 'http://local-supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-test-service-key';
  process.env.GEMINI_API_KEY = 'local-test-gemini-key';

  t.after(() => {
    globalThis.fetch = originalFetch;
    Module._resolveFilename = originalResolve;
    Module._load = originalLoad;
    require.extensions['.ts'] = originalTsLoader;
    delete require.cache[require.resolve('../src/app/api/chat/route.ts')];
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/auth/v1/user') {
      return Response.json({ id: userId, email: 'user@example.test', email_confirmed_at: new Date().toISOString() });
    }
    if (url.pathname === '/rest/v1/terms_acceptances') return Response.json([{ user_id: userId }]);
    if (url.pathname === '/rest/v1/rpc/admin_user_is_restricted') return Response.json(false);
    if (url.pathname === '/rest/v1/admin_platform_settings') return Response.json([{ setting_value: { enabled: false } }]);
    if (url.pathname === '/rest/v1/rpc/reserve_eligible_chat_request') {
      const payload = JSON.parse(init.body);
      assert.equal(payload.p_user_id, userId);
      assert.equal(payload.p_chat_request_id, requestId);
      if (reservationCreated) return Response.json({ state: 'in_progress' });
      reservationCreated = true;
      return Response.json({ state: 'reserved', claimed: true });
    }
    if (url.pathname === '/rest/v1/chat_conversations' || url.pathname === '/rest/v1/chat_messages') {
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/rest/v1/rpc/complete_eligible_chat_reward') return Response.json('1');
    throw new Error(`Unexpected Supabase path ${url.pathname}`);
  };

  const { POST } = require('../src/app/api/chat/route.ts');
  const timestamp = new Date().toISOString();
  const payload = {
    conversationId, chatRequestId: requestId, assistantMessageId,
    utcDate: timestamp.slice(0, 10), conversationTitle: 'Concurrency check',
    conversationCreatedAt: timestamp, userMessageCreatedAt: timestamp,
    messages: [{ role: 'user', content: 'Please answer once.' }],
  };
  const makeRequest = () => new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { Authorization: 'Bearer local-test-user-token', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const [first, replay] = await Promise.all([POST(makeRequest()), POST(makeRequest())]);
  assert.equal(providerCalls, 1);
  assert.deepEqual([first.status, replay.status].sort(), [200, 409]);
  const rejected = first.status === 409 ? first : replay;
  assert.equal((await rejected.json()).code, 'CHAT_REQUEST_IN_PROGRESS');
  const streamResponse = first.status === 200 ? first : replay;
  await streamResponse.text();
  assert.equal(providerCalls, 1);
});
