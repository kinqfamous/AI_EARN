import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Module from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
const require = createRequire(import.meta.url),
  originalLoad = Module._load,
  loader = require.extensions[".ts"];
const id = "11111111-1111-4111-8111-111111111111";
const operationId = "33333333-3333-4333-8333-333333333333";
const token = (age) =>
  `header.${Buffer.from(JSON.stringify({ role: "authenticated", aal: "aal2", exp: Math.floor(Date.now() / 1000) + 3600, amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - age }] })).toString("base64url")}.signature`;
let context = null,
  published = false,
  badDto = false;
const calls = [];
const dto = {
  available: "42",
  reserved: "8",
  total: "50",
  asOf: new Date().toISOString(),
};
Module._load = function (name, ...args) {
  if (name === "server-only") return {};
  if (name === "@/lib/platform-wallet/validation")
    return require("../src/lib/platform-wallet/validation.ts");
  if (name === "@/lib/security/request-origin")
    return require("../src/lib/security/request-origin.ts");
  if (name === "@/lib/admin/auth")
    return {
      getManagementContext: async () => context,
      getVerifiedSession: async () => ({ userId: id }),
      isSuperAdmin: (c) => c?.role === "super_admin",
      noStoreHeaders: () => ({ "Cache-Control": "no-store" }),
      getFinancialOperationBlockResponse: async () => null,
      adminRpc: async (name, args) => {
        calls.push({ name, args });
        if (name === "platform_wallet_rejection") return {};
        if (name === "platform_wallet_public_balance" && published)
          return badDto ? { ...dto, audit: ["secret"] } : dto;
        throw Error("private database details");
      },
      adminSessionRpc: async (c, name, args) => {
        calls.push({ name, args, bearer: c.bearer });
        if (name === "platform_wallet_balance") return dto;
        if (name === "platform_wallet_set_visibility")
          return {
            ok: true,
            visibility: args.p_visibility,
            operationId: args.p_operation_id,
          };
        return { saved: true };
      },
    };
  return originalLoad.call(this, name, ...args);
};
require.extensions[".ts"] = (module, filename) =>
  module._compile(
    ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename,
  );
const balance = require("../src/app/api/public/platform-wallet/balance/route.ts");
const admin = require("../src/app/api/admin/platform-wallet/route.ts");
const campaign = require("../src/lib/campaigns/server.ts");
const read = () =>
  balance.GET(
    new Request("https://aiearn.chat/api/public/platform-wallet/balance"),
  );
const post = (body) =>
  new Request("https://aiearn.chat/api/admin/platform-wallet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
test("public balance endpoint no longer exposes anonymous treasury holdings", async () => {
  published = true;
  const response = await read();
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { code: "BALANCE_UNAVAILABLE" });
  assert.equal(calls.some(({ name }) => name === "platform_wallet_public_balance"), false);
  published = false;
  assert.equal((await read()).status, 404);
});
test("staff reads forward the verified bearer into the dedicated balance RPC", async () => {
  context = { userId: id, role: "moderator", aal2: false, bearer: token(1000) };
  assert.equal((await read()).status, 200);
  assert.equal(calls.at(-1).name, "platform_wallet_balance");
  assert.equal(calls.at(-1).bearer, context.bearer);
});
test("visibility changes always require primary plus fresh MFA and an explicit confirmed strict request", async () => {
  const body = {
    action: "set_visibility",
    visibility: "private",
    operationId,
    reason: "Reviewed public balance publication",
    confirmed: true,
  };
  assert.equal((await admin.POST(post(body))).status, 403);
  context = { ...context, role: "super_admin", aal2: true, bearer: token(301) };
  assert.equal((await admin.POST(post(body))).status, 403);
  context.bearer = token(0);
  assert.equal(
    (await admin.POST(post({ ...body, destinationUserId: id }))).status,
    400,
  );
  assert.equal(
    (await admin.POST(post({ ...body, confirmed: false }))).status,
    400,
  );
  const response = await admin.POST(post(body));
  assert.equal(response.status, 200);
  assert.equal(calls.at(-1).name, "platform_wallet_set_visibility");
  assert.equal(calls.at(-1).bearer, context.bearer);
  assert.equal(calls.at(-1).args.p_visibility, "private");
  const publicAttempt = await admin.POST(post({ ...body, visibility: "public" }));
  assert.equal(publicAttempt.status, 409);
  assert.equal((await publicAttempt.json()).code, "PUBLIC_VISIBILITY_DISABLED");
  assert.equal(calls.at(-1).name, "platform_wallet_rejection");
});
test("campaign financial actions forward primary session to MFA-enforced RPC without a caller actor", async () => {
  const request = () =>
    post({
      action: "fee_refund",
      id,
      values: {
        amount: 1,
        operation_id: operationId,
        reason: "Exceptional approved fee refund",
      },
    });
  context.bearer = token(301);
  assert.equal((await campaign.campaignPost(request(), true)).status, 403);
  context.bearer = token(0);
  assert.equal((await campaign.campaignPost(request(), true)).status, 200);
  assert.equal(calls.at(-1).name, "earning_financial_command");
  assert.equal(calls.at(-1).bearer, context.bearer);
  assert.equal("p_actor" in calls.at(-1).args, false);
});
test.after(() => {
  Module._load = originalLoad;
  require.extensions[".ts"] = loader;
});
