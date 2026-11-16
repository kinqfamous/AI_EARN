import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import assert from "node:assert/strict";
if (process.env.TREASURY_SECURITY_TEST_TARGET !== "disposable-local-postgres")
  throw Error(
    "Set TREASURY_SECURITY_TEST_TARGET=disposable-local-postgres. Only the dedicated /tmp Unix socket is allowed.",
  );
const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    PGCONNECT_TIMEOUT: "3",
  },
  user = userInfo().username;
let db = "postgres";
const args = () => [
  "-X",
  "-qAt",
  "-h",
  "/tmp/earning-pg",
  "-p",
  "55481",
  "-U",
  user,
  "-d",
  db,
  "-v",
  "ON_ERROR_STOP=1",
];
const service = `set request.jwt.claims='{"role":"service_role"}';`;
function sql(query) {
  const r = spawnSync(
    "/usr/lib/postgresql/18/bin/psql",
    [...args(), "-c", service, "-c", query],
    { env, encoding: "utf8", timeout: 30000 },
  );
  if (r.error) throw r.error;
  if (r.status) throw Error(r.stderr);
  return r.stdout.trim();
}
function parallel(query) {
  return new Promise((resolve, reject) => {
    const p = spawn(
      "/usr/lib/postgresql/18/bin/psql",
      [...args(), "-c", service, "-c", query],
      { env },
    );
    let out = "",
      error = "";
    p.stdout.on("data", (v) => (out += v));
    p.stderr.on("data", (v) => (error += v));
    p.on("error", reject);
    p.on("close", (code) =>
      resolve({ ok: code === 0, out: out.trim(), error }),
    );
  });
}
const q = (v) => `'${String(v).replaceAll("'", "''")}'`,
  json = (v) => `${q(JSON.stringify(v))}::jsonb`,
  file = (p) => sql(readFileSync(p, "utf8"));
const earning = (actor, action, id = null, values = {}) =>
  JSON.parse(
    sql(
      `select earning_command(${q(actor)},${q(action)},${id ? q(id) : "null"},${json(values)})`,
    ),
  );
assert.equal(sql("show data_directory"), "/tmp/earning-pg/data");
assert.equal(sql("show listen_addresses"), "");
const name = `treasury_security_${randomUUID().replaceAll("-", "")}`;
sql(`create database ${name}`);
db = name;
let checks = 0;
const pass = (m) => {
  checks++;
  console.log(`PASS: ${m}`);
};
try {
  file("tests/sql/campaigns_bootstrap.sql");
  sql(`alter table admin_audit_logs add column outcome text not null default 'success';
    alter table admin_audit_logs add constraint actual_staff_role check(actor_role in ('super_admin','moderator'));
    create unique index single_primary on admin_staff_roles(role) where role='super_admin';
    alter table auth.users add column email text, add column last_sign_in_at timestamptz;
    alter table user_subscriptions add column created_at timestamptz;
    create table account_enforcement_events(id uuid,target_user_id uuid,action text,expires_at timestamptz,created_at timestamptz);`);
  file("supabase/migrations/202611090001_x_social_task.sql");
  file("supabase/migrations/202611130001_tasks_quests_community.sql");
  file("supabase/migrations/202611130003_campaign_notifications.sql");
  file("supabase/migrations/202611110006_historical_diamond_mint_totals.sql");
  file("supabase/migrations/202611130002_campaign_supply_reservations.sql");
  file("supabase/migrations/202611130004_platform_diamond_wallet.sql");
  const add = (amount = 0) => {
    const id = randomUUID();
    sql(`insert into auth.users(id,email_confirmed_at) values(${q(id)},clock_timestamp());insert into diamond_wallets(user_id,available_diamonds) values(${q(id)},${amount});
    insert into eligible_chat_earning_events(user_id,chat_request_id,eligible_diamonds) values(${q(id)},${q(randomUUID())},${amount})`);
    return id;
  };
  const admin = add(),
    mod = add(),
    ordinary = add(),
    creator = add(100000),
    treasury = add(1000),
    otherTreasury = add();
  sql(
    `insert into admin_staff_roles values(${q(admin)},'super_admin'),(${q(mod)},'moderator')`,
  );
  const pricing = {
    enabled: true,
    fee_bps: 3000,
    packages: [
      {
        id: "basic",
        name: "Basic",
        reward: 5,
        requirements: "Original public feedback",
        enabled: true,
      },
    ],
    allowed_types: ["community_feedback"],
    min_participants: 1,
    max_participants: 1000,
    durations: [24],
    max_funding: 1000000,
    platform_user_id: treasury,
  };
  const quoteValues = {
    title: "Treasury security test",
    description: "Original useful community feedback",
    instructions: "Public original response and disclosure",
    destination_url: "https://x.com/AiearnChat",
    category: "community_feedback",
    package_id: "basic",
    quantity: 10,
    duration_hours: 24,
  };
  earning(admin, "pricing", null, pricing);
  // A genuine obligation predates isolation; it must remain settleable afterward.
  const legacy = earning(treasury, "community_quote", null, quoteValues)
    .campaign.id;
  earning(treasury, "fund", legacy, { confirmed: true });
  const state = () =>
    sql(
      "select jsonb_build_array((select jsonb_agg(to_jsonb(w) order by user_id) from diamond_wallets w),(select jsonb_agg(to_jsonb(t) order by id) from community_transfers t),get_public_diamond_totals())",
    );
  const before = state();
  file("supabase/migrations/202611130005_treasury_access_visibility.sql");
  assert.equal(state(), before);
  pass(
    "migration preserves every balance, historical journal and supply counter",
  );
  const claims = (
    actor = admin,
    age = 0,
    role = "authenticated",
    aal = "aal2",
  ) =>
    `set role ${role};set request.jwt.claims=${json({ role, sub: actor, aal, exp: Math.floor(Date.now() / 1000) + 3600, amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - age }] }).replace("::jsonb", "")};`;
  const run = (
    query,
    actor = admin,
    age = 0,
    role = "authenticated",
    aal = "aal2",
  ) =>
    JSON.parse(
      sql(`${claims(actor, age, role, aal)}${query}`)
        .split("\n")
        .at(-1),
    );
  const financial = (action, id = null, values = {}, actor = admin, age = 0) =>
    run(
      `select earning_financial_command(${q(action)},${id ? q(id) : "null"},${json(values)})`,
      actor,
      age,
    );
  const wallet = (u) =>
    JSON.parse(
      sql(`select to_jsonb(w) from diamond_wallets w where user_id=${q(u)}`),
    );
  const transfer = (
    action = "transfer",
    amount = "1",
    actor = admin,
    age = 0,
    op = randomUUID(),
  ) =>
    run(
      `select platform_wallet_command(${q(action)},${q(amount)},'Reviewed treasury security test',${q(op)},${q(treasury)},true)`,
      actor,
      age,
    );
  const visibility = (mode, actor = admin, age = 0, op = randomUUID()) =>
    run(
      `select platform_wallet_set_visibility(${q(mode)},${q(op)},'Reviewed balance publication policy',true)`,
      actor,
      age,
    );
  const balance = (actor = admin) =>
    run("select platform_wallet_balance()", actor);
  const publicBalance = () =>
    run("select platform_wallet_public_balance()", ordinary, 0, "anon");
  const supply = () => JSON.parse(sql("select get_public_diamond_totals()"));
  assert.throws(() => publicBalance(), /Balance unavailable/);
  assert.throws(() => balance(mod), /Balance unavailable/);
  assert.throws(() => balance(ordinary), /Balance unavailable/);
  assert.deepEqual(Object.keys(balance()).sort(), [
    "asOf",
    "available",
    "reserved",
    "total",
  ]);
  assert.equal(
    run("select platform_wallet_snapshot()").balanceVisibility,
    "private",
  );
  pass(
    "private default denies anonymous, ordinary and moderator reads; primary sees safe aggregate and privileged snapshot separately",
  );
  for (const mode of ["private", "staff", "public"]) {
    const beforeMode = state();
    visibility(mode);
    assert.equal(state(), beforeMode);
    for (const actor of [mod, ordinary, treasury]) {
      assert.equal(transfer("transfer", "1", actor).ok, false);
      assert.equal(transfer("burn", "1", actor).ok, false);
      assert.throws(
        () => visibility("public", actor),
        /PRIMARY_ADMIN_REQUIRED/,
      );
      assert.throws(
        () => financial("pricing", null, pricing, actor),
        /PRIMARY_ADMIN_REQUIRED/,
      );
      assert.throws(
        () => run("select platform_wallet_snapshot()", actor),
        /Primary administrator session required/,
      );
    }
    if (mode === "private")
      assert.throws(() => balance(mod), /Balance unavailable/);
    else assert.equal(typeof balance(mod).available, "string");
    if (mode === "public")
      assert.deepEqual(Object.keys(publicBalance()).sort(), [
        "asOf",
        "available",
        "reserved",
        "total",
      ]);
    else assert.throws(() => publicBalance(), /Balance unavailable/);
  }
  visibility("private");
  assert.throws(() => publicBalance(), /Balance unavailable/);
  sql(`insert into restrictions(user_id) values(${q(mod)})`);
  visibility("staff");
  assert.throws(() => balance(mod), /Balance unavailable/);
  sql(`delete from restrictions where user_id=${q(mod)}`);
  pass(
    "all three modes preserve financial authorization; public DTO is aggregate-only, revocation immediate, restricted moderators denied",
  );
  assert.equal(
    transfer("transfer", "1", admin, 301).code,
    "FRESH_MFA_REQUIRED",
  );
  assert.equal(transfer("burn", "1", admin, 301).code, "FRESH_MFA_REQUIRED");
  assert.throws(() => visibility("public", admin, 301), /FRESH_MFA_REQUIRED/);
  assert.throws(
    () => financial("pricing", null, pricing, admin, 301),
    /FRESH_MFA_REQUIRED/,
  );
  assert.throws(
    () =>
      run(
        "select earning_financial_command('pricing',null,'{}')",
        admin,
        0,
        "authenticated",
        "aal1",
      ),
    /MFA_REQUIRED/,
  );
  for (const action of [
    "pricing",
    "fee_refund",
    "approve_campaign",
    "reject_campaign",
    "refund",
  ])
    assert.throws(
      () => earning(admin, action, legacy, pricing),
      /Authenticated primary administrator with fresh MFA required/,
    );
  assert.throws(
    () =>
      sql(
        "set role service_role;select earning_financial_command('pricing',null,'{}')",
      ),
    /permission denied/,
  );
  pass(
    "stale MFA and AAL1 rejected in database; legacy service financial RPCs and direct service impersonation denied",
  );
  const totalBefore = supply(),
    sourceBefore = wallet(treasury),
    personalBefore = wallet(admin);
  const operation = randomUUID();
  const receipt = transfer("transfer", "7", admin, 0, operation);
  assert.equal(receipt.ok, true);
  assert.equal(transfer("transfer", "7", admin, 0, operation).replayed, true);
  assert.equal(
    wallet(treasury).available_diamonds,
    sourceBefore.available_diamonds - 7,
  );
  assert.equal(
    wallet(admin).available_diamonds,
    personalBefore.available_diamonds + 7,
  );
  assert.deepEqual(supply(), totalBefore);
  assert.equal(transfer("burn", "3").ok, true);
  assert.equal(
    BigInt(supply().totalDiamondsBurned),
    BigInt(totalBefore.totalDiamondsBurned) + 3n,
  );
  assert.equal(
    wallet(treasury).reserved_diamonds,
    sourceBefore.reserved_diamonds,
  );
  assert.equal(
    sql("select count(*) from campaign_private.treasury_wallet_permits"),
    "0",
  );
  pass(
    "primary fresh-MFA transfers preserve supply and replay once; burns increment total burned once without touching escrow",
  );
  // Emulate powerful existing service RPCs: even these table privileges cannot debit treasury without a private permit.
  sql(`grant usage on schema public,auth to authenticated,anon,service_role;
   grant select,update,delete on diamond_wallets to authenticated,service_role;
   create policy test_service on diamond_wallets for all to service_role using(true) with check(true);
   create policy test_owner on diamond_wallets for all to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());`);
  assert.equal(
    sql(
      `${claims(treasury)}select count(*) from diamond_wallets where user_id=${q(treasury)}`,
    )
      .split("\n")
      .at(-1),
    "0",
  );
  for (const mutation of [
    "available_diamonds=available_diamonds-1",
    "available_diamonds=available_diamonds-1,reserved_diamonds=reserved_diamonds+1",
    "burned_diamonds=burned_diamonds+1",
  ]) {
    assert.throws(
      () =>
        sql(
          `set role service_role;update diamond_wallets set ${mutation} where user_id=${q(treasury)}`,
        ),
      /Treasury spending/,
    );
  }
  assert.throws(
    () =>
      sql(
        `set role service_role;delete from diamond_wallets where user_id=${q(treasury)}`,
      ),
    /Treasury wallet deletion/,
  );
  assert.throws(
    () =>
      sql(
        `${claims(treasury)}select campaign_private.permit_treasury_delta(${q(treasury)},-1,0,0)`,
      ),
    /permission denied/,
  );
  assert.throws(
    () =>
      sql(
        `set role service_role;set campaign.treasury_authorized='true';update diamond_wallets set available_diamonds=available_diamonds-1 where user_id=${q(treasury)}`,
      ),
    /Treasury spending/,
  );
  assert.throws(
    () =>
      sql(
        `update diamond_wallets set reserved_diamonds=reserved_diamonds-1 where user_id=${q(treasury)}`,
      ),
    /Treasury reserved obligations do not reconcile/,
  );
  assert.throws(
    () =>
      sql(`insert into admin_staff_roles values(${q(treasury)},'moderator')`),
    /Treasury identity cannot become staff/,
  );
  assert.throws(
    () => earning(treasury, "community_quote", null, quoteValues),
    /Account restricted/,
  );
  assert.equal(sql(`select admin_user_is_restricted(${q(treasury)})`), "t");
  const users = JSON.parse(sql("select admin_search_users()"));
  assert.equal(
    users.users.some((u) => u.id === treasury),
    false,
  );
  pass(
    "ordinary owner RLS, direct table/RPC calls, forged GUC, reserve manipulation, staff assignment and generic user-directory bypasses denied",
  );
  financial("approve_campaign", legacy);
  const legacyReserved = wallet(treasury).reserved_diamonds;
  assert.ok(legacyReserved > 0);
  earning(admin, "close", legacy);
  financial("refund", legacy, {
    reason: "Refund unused historical campaign escrow",
  });
  assert.equal(wallet(treasury).reserved_diamonds, 0);
  assert.equal(
    sql(`select escrow from community_funding where campaign_id=${q(legacy)}`),
    "0",
  );
  const campaign = earning(creator, "community_quote", null, quoteValues)
    .campaign.id;
  earning(creator, "fund", campaign, { confirmed: true });
  const oldAvailable = wallet(treasury).available_diamonds;
  financial("approve_campaign", campaign);
  const fee = Number(
    sql(`select fee from community_funding where campaign_id=${q(campaign)}`),
  );
  assert.equal(wallet(treasury).available_diamonds, oldAvailable + fee);
  const reserved = wallet(creator).reserved_diamonds;
  const refund = {
    amount: 1,
    reason: "Exceptional authorized fee refund",
    operation_id: randomUUID(),
  };
  assert.throws(
    () => financial("fee_refund", campaign, refund, mod),
    /PRIMARY_ADMIN_REQUIRED/,
  );
  assert.throws(
    () => financial("fee_refund", campaign, refund, admin, 301),
    /FRESH_MFA_REQUIRED/,
  );
  financial("fee_refund", campaign, refund);
  financial("fee_refund", campaign, refund);
  assert.equal(wallet(treasury).available_diamonds, oldAvailable + fee - 1);
  assert.equal(wallet(creator).reserved_diamonds, reserved);
  pass(
    "historical treasury-created escrow settles; legitimate fees continue; exceptional refunds require primary fresh MFA and preserve participant backing",
  );
  financial("pricing", null, { ...pricing, platform_user_id: otherTreasury });
  assert.equal(sql(`select platform_wallet_is_treasury(${q(treasury)})`), "t");
  assert.equal(
    sql(`select platform_wallet_is_treasury(${q(otherTreasury)})`),
    "t",
  );
  assert.throws(
    () =>
      sql(
        `update diamond_wallets set available_diamonds=available_diamonds-1 where user_id=${q(treasury)}`,
      ),
    /Treasury spending/,
  );
  assert.throws(
    () => financial("pricing", null, { ...pricing, platform_user_id: admin }),
    /Separate institutional treasury required/,
  );
  assert.equal(
    sql("select count(*) from campaign_private.treasury_wallet_permits"),
    "0",
  );
  pass(
    "pricing changes preserve historical treasury isolation and cannot convert a personal staff account into treasury",
  );
  assert.equal(
    sql(
      "select sum(available_diamonds+reserved_diamonds) from diamond_wallets",
    ),
    "100997",
  );
  assert.equal(
    JSON.parse(sql("select get_public_roadmap_supply()")).status,
    "verified",
  );
  assert.equal(
    sql("select count(*) from campaign_private.treasury_financial_context"),
    "0",
  );
  console.log(
    `PASS: ${checks} treasury access and visibility database scenario groups`,
  );
} finally {
  db = "postgres";
  sql(`drop database ${name} with(force)`);
}
