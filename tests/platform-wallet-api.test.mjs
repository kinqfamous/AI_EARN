import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Module from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
const require = createRequire(import.meta.url),
  originalLoad = Module._load,
  loader = require.extensions[".ts"];
let session = null,
  context = null,
  auditUnavailable = false,
  transportFailure = false,
  result = {
    ok: true,
    transaction: {
      id: "44444444-4444-4444-8444-444444444444",
      operation_id: "33333333-3333-4333-8333-333333333333",
      treasury_user_id: "22222222-2222-4222-8222-222222222222",
      actor_user_id: "11111111-1111-4111-8111-111111111111",
      destination_user_id: "11111111-1111-4111-8111-111111111111",
      action: "transfer",
      amount: "10",
      reason: "Reviewed treasury transfer",
      created_at: new Date().toISOString(),
    },
  };
const calls = [];
Module._load = function (name, ...args) {
  if (name === "server-only") return {};
  if (name === "@/lib/security/request-origin")
    return require("../src/lib/security/request-origin.ts");
  if (name === "@/lib/platform-wallet/validation")
    return require("../src/lib/platform-wallet/validation.ts");
  if (name === "@/lib/admin/auth")
    return {
      getVerifiedSession: async () => session,
      getManagementContext: async () => context,
      isSuperAdmin: (c) => c?.role === "super_admin",
      noStoreHeaders: () => ({ "Cache-Control": "no-store" }),
      adminRpc: async (name, args) => {
        calls.push({ name, args });
        if (auditUnavailable) throw Error("synthetic audit outage");
        return { ok: false };
      },
      adminSessionRpc: async (c, name, args) => {
        calls.push({ name, args, bearer: c.bearer });
        if (transportFailure) throw Error("Private transport details");
        return name === "platform_wallet_snapshot"
          ? { configured: true }
          : result;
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
const route = require("../src/app/api/admin/platform-wallet/route.ts");
const id = "11111111-1111-4111-8111-111111111111",
  treasury = "22222222-2222-4222-8222-222222222222",
  operation = "33333333-3333-4333-8333-333333333333";
const bearer = (age) =>
  `header.${Buffer.from(JSON.stringify({ role: "authenticated", aal: "aal2", exp: Math.floor(Date.now() / 1000) + 3600, amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - age }] })).toString("base64url")}.signature`;
const payload = {
  action: "transfer",
  amount: "10",
  reason: "Reviewed treasury transfer",
  operationId: operation,
  expectedTreasuryUserId: treasury,
  confirmed: true,
};
const request = (body = payload, origin) =>
  new Request("https://aiearn.chat/api/admin/platform-wallet", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(origin ? { Origin: origin } : {}),
    },
    body: JSON.stringify(body),
  });
test("treasury route audits rejected access and requires primary identity plus recent MFA", async () => {
  assert.equal((await route.POST(request())).status, 401);
  assert.equal(calls.at(-1).name, "platform_wallet_rejection");
  assert.equal(calls.at(-1).args.p_actor, null);
  session = { userId: id };
  context = { userId: id, role: "moderator", aal2: true, bearer: bearer(0) };
  assert.equal((await route.POST(request())).status, 403);
  assert.equal(calls.at(-1).name, "platform_wallet_rejection");
  assert.equal(
    (
      await route.GET(
        new Request("https://aiearn.chat/api/admin/platform-wallet"),
      )
    ).status,
    403,
  );
  context = { ...context, role: "super_admin", aal2: false };
  assert.equal((await route.POST(request())).status, 403);
  assert.equal(calls.at(-1).args.p_code, "MFA_REQUIRED");
  context.aal2 = true;
  context.bearer = bearer(301);
  assert.equal((await route.POST(request())).status, 403);
  assert.equal(calls.at(-1).args.p_code, "FRESH_MFA_REQUIRED");
  context.bearer = bearer(0);
  assert.equal(
    (await route.POST(request(payload, "https://evil.test"))).status,
    403,
  );
  assert.equal(calls.at(-1).args.p_code, "ORIGIN_NOT_ALLOWED");
  assert.equal(
    (await route.POST(request({ ...payload, destinationUserId: "arbitrary" })))
      .status,
    400,
  );
  assert.equal(
    (await route.POST(request({ ...payload, amount: "5.5" }))).status,
    400,
  );
  assert.equal((await route.POST(request())).status, 200);
  assert.equal(calls.at(-1).bearer, context.bearer);
  assert.equal(calls.at(-1).args.p_amount, "10");
  assert.equal("p_destination" in calls.at(-1).args, false);
  assert.equal("p_actor" in calls.at(-1).args, false);
});
test("treasury status uses the verified JWT and operation id for recovery; errors never claim success", async () => {
  context = { userId: id, role: "super_admin", aal2: true, bearer: bearer(0) };
  session = { userId: id };
  assert.equal(
    (
      await route.GET(
        new Request(
          `https://aiearn.chat/api/admin/platform-wallet?operationId=${operation}`,
        ),
      )
    ).status,
    200,
  );
  assert.equal(calls.at(-1).args.p_operation_id, operation);
  assert.equal(calls.at(-1).bearer, context.bearer);
  assert.equal(
    (
      await route.GET(
        new Request("https://aiearn.chat/api/admin/platform-wallet?page=-1"),
      )
    ).status,
    400,
  );
  result = { ok: false, code: "INSUFFICIENT_TREASURY_FUNDS" };
  const denied = await route.POST(request());
  assert.equal(denied.status, 409);
  assert.equal((await denied.json()).ok, false);
  result = { ok: true, transaction: { id: "malformed" } };
  assert.equal((await route.POST(request())).status, 503);
  transportFailure = true;
  const unknown = await route.POST(request());
  const body = await unknown.json();
  assert.equal(unknown.status, 503);
  assert.equal(body.code, "OPERATION_UNCONFIRMED");
  assert.equal(body.operationId, operation);
  assert.equal(
    JSON.stringify(body).includes("Private transport details"),
    false,
  );
  transportFailure = false;
  context = null;
  auditUnavailable = true;
  const auditFailure = await route.POST(request());
  assert.equal(auditFailure.status, 503);
  assert.equal((await auditFailure.json()).code, "AUDIT_UNAVAILABLE");
});
process.on("exit", () => {
  Module._load = originalLoad;
  require.extensions[".ts"] = loader;
});
