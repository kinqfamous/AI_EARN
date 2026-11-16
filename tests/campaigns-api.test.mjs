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
  staff = null,
  financialError = null,
  blocked = false;
const calls = [];
Module._load = function (name, ...args) {
  if (name === "server-only") return {};
  if (name === "@/lib/platform-wallet/validation") return require("../src/lib/platform-wallet/validation.ts");
  if (name === "@/lib/security/request-origin")
    return require("../src/lib/security/request-origin.ts");
  if (name === "@/lib/admin/auth")
    return {
      adminRpc: async (name, args) => {
        calls.push({ name, args });
        return { saved: true };
      },
      adminSessionRpc: async (name, args) => {
        calls.push({ name, args });
        if (financialError) throw new Error(financialError);
        return { saved: true };
      },
      getVerifiedSession: async () => session,
      getManagementContext: async () => staff,
      getFinancialOperationBlockResponse: async () =>
        blocked
          ? Response.json({ code: "MAINTENANCE" }, { status: 503 })
          : null,
      noStoreHeaders: () => ({ "Cache-Control": "no-store" }),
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
const { campaignGet, campaignPost } = require("../src/lib/campaigns/server.ts");
const id = "11111111-1111-4111-8111-111111111111",
  req = (action, values = {}, extra = {}) =>
    new Request("https://aiearn.chat/api/campaigns", {
      method: "POST",
      body: JSON.stringify({ action, id, values, ...extra }),
      headers: { "Content-Type": "application/json" },
    });
test("campaign routes enforce verified identity, admin MFA, moderator operations and maintenance", async () => {
  assert.equal((await campaignPost(req("claim"))).status, 401);
  assert.equal(calls.length, 0);
  session = { userId: id };
  assert.equal((await campaignPost(req("pricing"))).status, 403);
  assert.equal(
    (
      await campaignGet(
        new Request("https://aiearn.chat/api/campaigns?scope=admin"),
      )
    ).status,
    400,
  );
  assert.equal(
    (await campaignPost(req("claim", {}, { user_id: "spoofed" }))).status,
    400,
  );
  assert.equal((await campaignPost(req("claim"))).status, 200);
  assert.equal(calls.at(-1).args.p_actor, id);
  staff = { role: "moderator", aal2: true };
  assert.equal((await campaignPost(req("pricing"), true)).status, 403);
  assert.equal((await campaignPost(req("fee_refund"), true)).status, 403);
  assert.equal(
    (await campaignPost(req("review", { decision: "approved" }), true)).status,
    200,
  );
  staff = { role: "super_admin", aal2: false };
  assert.equal((await campaignPost(req("open"), true)).status, 403);
  staff.aal2 = true;
  assert.equal((await campaignPost(req("open"), true)).status, 200);
  blocked = true;
  const before = calls.length;
  assert.equal(
    (await campaignPost(req("fund", { confirmed: true }))).status,
    503,
  );
  assert.equal(calls.length, before);
  blocked = false;
});
test("campaign routes reject arbitrary evidence uploads and client-manipulated quotes before RPC", async () => {
  const before = calls.length;
  assert.equal(
    (
      await campaignPost(
        req("submit", {
          requirement_id: id,
          proof: { screenshot: "file.png" },
        }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await campaignPost(
        req("submit", {
          requirement_id: id,
          proof: { public_url: "javascript:alert(1)" },
        }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await campaignPost(
        req("community_quote", {
          title: "Title",
          description: "Description",
          instructions: "Public feedback",
          destination_url: "https://x.com/AiearnChat",
          category: "community_feedback",
          package_id: "basic",
          quantity: 10,
          duration_hours: 24,
          total: 1,
        }),
      )
    ).status,
    400,
  );
  assert.equal(calls.length, before);
  assert.equal(
    (
      await campaignGet(
        new Request("https://aiearn.chat/api/campaigns?page=-1"),
      )
    ).status,
    400,
  );
});
test("community funding requires an existing treasury and reports staff overlap safely", async () => {
  session = { userId: id };
  const now = Math.floor(Date.now() / 1000);
  const bearer = `e30.${Buffer.from(JSON.stringify({ role: "authenticated", aal: "aal2", exp: now + 300, amr: [{ method: "totp", timestamp: now }] })).toString("base64url")}.sig`;
  staff = { userId: id, email: "admin@example.test", role: "super_admin", aal2: true, bearer };
  const pricing = {
    enabled: true,
    fee_bps: 3000,
    minimum_reward: 5,
    moderator_reviews: true,
    packages: [{ id: "basic", name: "Basic", reward: 5, requirements: "Original disclosed task", enabled: true }],
    allowed_types: ["sponsored_post"],
    policy_authorization: null,
    min_participants: 1,
    max_participants: 1000,
    durations: [24],
    max_funding: 1000000,
    platform_user_id: null,
  };
  const before = calls.length;
  const missing = await campaignPost(req("pricing", pricing), true);
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).code, "TREASURY_NOT_CONFIGURED");
  assert.equal(calls.length, before, "missing treasury is rejected before financial RPC");

  financialError = "Separate institutional treasury required";
  const overlap = await campaignPost(req("pricing", { ...pricing, platform_user_id: "22222222-2222-4222-8222-222222222222" }), true);
  assert.equal(overlap.status, 409);
  assert.equal((await overlap.json()).code, "SEPARATE_TREASURY_REQUIRED");
  financialError = null;
});
process.on("exit", () => {
  Module._load = originalLoad;
  require.extensions[".ts"] = loader;
});
