import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import assert from "node:assert/strict";
if (process.env.PLATFORM_WALLET_TEST_TARGET !== "disposable-local-postgres")
  throw Error(
    "Set PLATFORM_WALLET_TEST_TARGET=disposable-local-postgres. Only the dedicated /tmp Unix socket is allowed.",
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
const name = `platform_wallet_${randomUUID().replaceAll("-", "")}`;
sql(`create database ${name}`);
db = name;
let checks = 0;
const pass = (m) => {
  checks++;
  console.log(`PASS: ${m}`);
};
try {
  file("tests/sql/campaigns_bootstrap.sql");
  sql(`alter table admin_audit_logs add column outcome text not null default 'success' check(outcome in ('success','rejected'));
  alter table admin_audit_logs add constraint actual_staff_role check(actor_role in ('super_admin','moderator'));
  create trigger actual_admin_audit_immutable before update or delete on admin_audit_logs for each row execute function prevent_admin_audit_mutation();
  create unique index actual_single_primary on admin_staff_roles(role) where role='super_admin';`);
  const legacy = readFileSync(
    "supabase/migrations/202610300007_admin_moderator_rbac.sql",
    "utf8",
  );
  sql(
    legacy.slice(
      legacy.indexOf(
        "create or replace function public.admin_adjust_diamonds(",
      ),
      legacy.indexOf(
        "create or replace view public.leaderboard_earning_events",
      ),
    ),
  );
  file("supabase/migrations/202611090001_x_social_task.sql");
  file("supabase/migrations/202611130001_tasks_quests_community.sql");
  file("supabase/migrations/202611130003_campaign_notifications.sql");
  file("supabase/migrations/202611110006_historical_diamond_mint_totals.sql");
  file("supabase/migrations/202611130002_campaign_supply_reservations.sql");
  // Synthetic historical records exist before the new migration. Their balances,
  // escrow and already-recognized fees must survive without any reclassification.
  const historicalCreator = randomUUID(),
    historicalTreasury = randomUUID(),
    historicalReviewer = randomUUID(),
    historicalCampaign = randomUUID();
  sql(`insert into auth.users(id,email_confirmed_at) values(${q(historicalCreator)},clock_timestamp()),(${q(historicalTreasury)},clock_timestamp()),(${q(historicalReviewer)},clock_timestamp());
   insert into diamond_wallets(user_id,available_diamonds,reserved_diamonds) values(${q(historicalCreator)},28,50),(${q(historicalTreasury)},22,0);
   insert into eligible_chat_earning_events(user_id,chat_request_id,eligible_diamonds) values(${q(historicalCreator)},${q(randomUUID())},100);
   insert into community_pricing(enabled,fee_bps,packages,min_participants,max_participants,durations,max_funding,platform_user_id)
    values(true,3000,'[{"id":"basic","name":"Basic","reward":5,"requirements":"Original disclosed feedback","enabled":true}]',1,100,array[24],1000000,${q(historicalTreasury)});
   insert into earning_campaigns(id,kind,title,description,creator_id,max_per_user,status,first_opened_at,ends_at,max_participants,budget)
    values(${q(historicalCampaign)},'community','Historical community campaign','A previously funded campaign',${q(historicalCreator)},5,'open',clock_timestamp()-interval '1 hour',clock_timestamp()+interval '23 hours',10,50);
   insert into earning_requirements(campaign_id,position,title,type,reward,config) values(${q(historicalCampaign)},0,'Original feedback','social_submission',5,'{"proof_fields":["public_url"]}');
   insert into community_funding(campaign_id,pricing_id,snapshot,package_id,duration_hours,quantity,reward,budget,fee,total,escrow,funded_at,activated_at,platform_user_id)
    select ${q(historicalCampaign)},id,to_jsonb(p),'basic',24,10,5,50,22,72,50,clock_timestamp()-interval '1 hour',clock_timestamp()-interval '1 hour',${q(historicalTreasury)} from community_pricing p order by id desc limit 1;
   insert into community_transfers(campaign_id,operation_key,event,user_id,amount,available_delta,reserved_delta,actor_id,reason)
    values(${q(historicalCampaign)},'historical-fund','fund',${q(historicalCreator)},72,-72,72,${q(historicalCreator)},'Historical campaign funding');
   insert into community_transfers(campaign_id,operation_key,event,user_id,counterparty_id,amount,available_delta,reserved_delta,counterparty_available_delta,actor_id,reason)
    values(${q(historicalCampaign)},'historical-fee','fee',${q(historicalCreator)},${q(historicalTreasury)},22,0,-22,22,${q(historicalReviewer)},'Historical fee recognition')`);
  const beforeMigration = sql(
    "select jsonb_build_array((select jsonb_agg(to_jsonb(w) order by user_id) from diamond_wallets w),get_public_diamond_totals(),(select jsonb_agg(to_jsonb(t) order by id) from community_transfers t),(select jsonb_agg(to_jsonb(f) order by campaign_id) from community_funding f))",
  );
  file("supabase/migrations/202611130004_platform_diamond_wallet.sql");
  assert.equal(
    sql(
      "select jsonb_build_array((select jsonb_agg(to_jsonb(w) order by user_id) from diamond_wallets w),get_public_diamond_totals()-'platformWalletDiamondsBurned',(select jsonb_agg(to_jsonb(t) order by id) from community_transfers t),(select jsonb_agg(to_jsonb(f) order by campaign_id) from community_funding f))",
    ),
    beforeMigration,
  );
  const add = () => {
    const id = randomUUID();
    sql(
      `insert into auth.users(id,email_confirmed_at) values(${q(id)},clock_timestamp());insert into diamond_wallets(user_id) values(${q(id)})`,
    );
    return id;
  };
  const admin = add(),
    mod = add(),
    ordinary = add(),
    creator = add(),
    treasury = add();
  sql(
    `insert into admin_staff_roles values(${q(admin)},'super_admin'),(${q(mod)},'moderator');select admin_adjust_diamonds(${q(admin)},${q(creator)},100000,'support_compensation','Synthetic disposable test funding',${q(randomUUID())})`,
  );
  const pricing = {
    enabled: true,
    fee_bps: 3000,
    packages: [
      {
        id: "basic",
        name: "Basic",
        reward: 5,
        requirements: "Original public feedback with disclosure",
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
  earning(admin, "pricing", null, pricing);
  const campaign = (owner = creator) =>
    earning(owner, "community_quote", null, {
      title: "Treasury integration test",
      description: "Original useful community feedback",
      instructions: "Public original response and disclosure",
      destination_url: "https://x.com/AiearnChat",
      category: "community_feedback",
      package_id: "basic",
      quantity: 100,
      duration_hours: 24,
    }).campaign.id;
  const collect = () => {
    const id = campaign();
    earning(creator, "fund", id, { confirmed: true });
    earning(admin, "approve_campaign", id);
    return id;
  };
  const first = collect();
  assert.equal(
    sql(
      `select available_diamonds from diamond_wallets where user_id=${q(treasury)}`,
    ),
    "215",
  );
  assert.ok(
    Number(sql("select count(*) from campaign_user_audit_events")) >= 2,
  );
  pass(
    "additive migration changes no balances or historical totals; real fee activation works with production staff-only audit constraint",
  );
  // JWTs are fixture claims, injected only inside this disposable PostgreSQL cluster.
  const session = (
    actor = admin,
    {
      aal = "aal2",
      age = 0,
      role = "authenticated",
      methods = null,
      expired = false,
    } = {},
  ) =>
    `set role authenticated;select set_config('request.jwt.claims',jsonb_build_object('role',${q(role)},'sub',${q(actor)},'aal',${q(aal)},'exp',extract(epoch from clock_timestamp())::bigint+${expired ? -1 : 3600},'amr',${methods ? json(methods) : `jsonb_build_array(jsonb_build_object('method','totp','timestamp',extract(epoch from clock_timestamp())::bigint-${age}))`})::text,false);`;
  const statement = (action, amount, operation = randomUUID(), opts = {}) =>
    `${session(opts.actor ?? admin, opts)}select platform_wallet_command(${q(action)},${q(amount)},${q(opts.reason ?? "Reviewed treasury operation")},${q(operation)},${q(opts.treasury ?? treasury)},${opts.confirmed === false ? "false" : "true"})`;
  const execute = (...a) =>
    JSON.parse(
      sql(statement(...a))
        .split("\n")
        .at(-1),
    );
  const snap = () =>
    JSON.parse(
      sql(`${session()}select platform_wallet_snapshot()`).split("\n").at(-1),
    );
  const supply = () => JSON.parse(sql("select get_public_roadmap_supply()"));
  const totals = () => JSON.parse(sql("select get_public_diamond_totals()"));
  const wallet = (u) =>
    JSON.parse(
      sql(`select to_jsonb(w) from diamond_wallets w where user_id=${q(u)}`),
    );
  const assertSupply = () => {
    const s = supply();
    assert.equal(s.status, "verified");
    assert.equal(
      BigInt(s.totalSupply),
      BigInt(s.lifetimeMinted) - BigInt(s.totalBurned),
    );
    assert.equal(
      BigInt(s.circulatingSupply),
      BigInt(s.totalSupply) - BigInt(s.stakedLocked),
    );
  };
  const originalTotals = totals(),
    initialSource = wallet(treasury),
    initialPersonal = wallet(admin);
  const transferId = randomUUID(),
    transfer = execute("transfer", "40", transferId);
  assert.equal(transfer.ok, true);
  assert.equal(transfer.transaction.destination_user_id, admin);
  assert.equal(
    wallet(treasury).available_diamonds,
    initialSource.available_diamonds - 40,
  );
  assert.equal(
    wallet(admin).available_diamonds,
    initialPersonal.available_diamonds + 40,
  );
  assert.deepEqual(totals(), originalTotals);
  assertSupply();
  const burnId = randomUUID(),
    burn = execute("burn", "15", burnId);
  assert.equal(burn.ok, true);
  assert.equal(wallet(treasury).burned_diamonds, 15);
  assert.equal(wallet(treasury).available_diamonds, 160);
  assert.equal(
    totals().totalDiamondsMinted,
    originalTotals.totalDiamondsMinted,
  );
  assert.equal(
    BigInt(totals().totalDiamondsBurned) -
      BigInt(originalTotals.totalDiamondsBurned),
    15n,
  );
  assertSupply();
  pass(
    "treasury transfer credits only authenticated primary wallet; burns reduce available and outstanding supply exactly, without changing minted supply",
  );
  assert.equal(execute("transfer", "40", transferId).replayed, true);
  assert.equal(execute("burn", "15", burnId).replayed, true);
  assert.equal(execute("burn", "16", burnId).code, "IDEMPOTENCY_CONFLICT");
  assert.equal(wallet(treasury).available_diamonds, 160);
  for (const amount of [
    "0",
    "-1",
    "1.5",
    "abc",
    "9223372036854775808",
    "1e2",
    " 5",
  ])
    assert.equal(execute("burn", amount).code, "INVALID_AMOUNT");
  assert.equal(execute("transfer", "161").code, "INSUFFICIENT_TREASURY_FUNDS");
  assert.equal(
    execute("burn", "1", randomUUID(), { confirmed: false }).code,
    "INVALID_REQUEST",
  );
  pass(
    "positive whole bigint validation, insufficient funds, explicit confirmation, exact replay and conflicting-id protection",
  );
  for (const options of [{ actor: mod }, { actor: ordinary }])
    assert.equal(
      execute("transfer", "1", randomUUID(), options).code,
      "PRIMARY_ADMIN_REQUIRED",
    );
  assert.equal(
    execute("burn", "1", randomUUID(), { aal: "aal1" }).code,
    "MFA_REQUIRED",
  );
  assert.equal(
    execute("burn", "1", randomUUID(), { age: 301 }).code,
    "FRESH_MFA_REQUIRED",
  );
  assert.equal(
    execute("burn", "1", randomUUID(), { methods: ["totp"] }).code,
    "FRESH_MFA_REQUIRED",
  );
  assert.equal(
    execute("burn", "1", randomUUID(), {
      methods: [
        { method: "password", timestamp: Math.floor(Date.now() / 1000) },
      ],
    }).code,
    "FRESH_MFA_REQUIRED",
  );
  assert.equal(
    execute("burn", "1", randomUUID(), { expired: true }).code,
    "AUTH_REQUIRED",
  );
  assert.equal(
    execute("burn", "1", randomUUID(), { role: "service_role" }).code,
    "AUTH_REQUIRED",
  );
  assert.throws(
    () =>
      sql(
        `set role anon;select platform_wallet_command('burn','1','Denied anonymous operation',${q(randomUUID())},${q(treasury)},true)`,
      ),
    /permission denied/,
  );
  assert.throws(
    () =>
      sql(
        `set role service_role;select platform_wallet_command('burn','1','Denied service impersonation',${q(randomUUID())},${q(treasury)},true)`,
      ),
    /permission denied/,
  );
  assert.throws(
    () =>
      sql(`set role authenticated;select * from platform_wallet_operations`),
    /permission denied/,
  );
  assert.throws(
    () =>
      sql(
        `set role authenticated;update diamond_wallets set available_diamonds=1`,
      ),
    /permission denied/,
  );
  assert.throws(
    () => sql(`${session(mod)}select platform_wallet_snapshot()`),
    /Primary administrator/,
  );
  assert.equal(wallet(treasury).available_diamonds, 160);
  pass(
    "database primary-only authorization, actual JWT identity/AAL/expiry/freshness, unauthenticated and service-role denial, no direct journal or wallet access",
  );
  const concurrentId = randomUUID(),
    parallelTransfer = await Promise.all(
      Array.from({ length: 8 }, () =>
        parallel(statement("transfer", "10", concurrentId)),
      ),
    );
  assert.ok(
    parallelTransfer.every(
      (x) => x.ok && JSON.parse(x.out.split("\n").at(-1)).ok,
    ),
  );
  assert.equal(
    sql(
      `select count(*) from platform_wallet_operations where operation_id=${q(concurrentId)}`,
    ),
    "1",
  );
  assert.equal(wallet(treasury).available_diamonds, 150);
  const concurrentBurn = randomUUID(),
    parallelBurn = await Promise.all(
      Array.from({ length: 8 }, () =>
        parallel(statement("burn", "10", concurrentBurn)),
      ),
    );
  assert.ok(
    parallelBurn.every((x) => x.ok && JSON.parse(x.out.split("\n").at(-1)).ok),
  );
  assert.equal(wallet(treasury).available_diamonds, 140);
  assert.equal(wallet(treasury).burned_diamonds, 25);
  const competing = await Promise.all(
    ["transfer", "burn"].map((action) => parallel(statement(action, "100"))),
  );
  assert.equal(
    competing.filter((x) => x.ok && JSON.parse(x.out.split("\n").at(-1)).ok)
      .length,
    1,
  );
  assert.equal(wallet(treasury).available_diamonds, 40);
  assertSupply();
  pass(
    "eight concurrent duplicate transfers/burns execute once each; concurrent distinct burn/transfer cannot overspend shared available funds",
  );
  collect();
  const balanceBefore = wallet(treasury).available_diamonds;
  const multiple = await Promise.all(
    Array.from({ length: 5 }, () =>
      parallel(
        statement("transfer", String(Math.floor(balanceBefore / 3) + 1)),
      ),
    ),
  );
  assert.equal(
    multiple.filter((x) => x.ok && JSON.parse(x.out.split("\n").at(-1)).ok)
      .length,
    2,
  );
  assertSupply();
  const treasuryOwned = earning(treasury, "community_quote", null, {
    title: "Reserved treasury campaign",
    description: "Participant rewards must remain protected",
    instructions: "Original public feedback",
    destination_url: "https://x.com/AiearnChat",
    category: "community_feedback",
    package_id: "basic",
    quantity: 1,
    duration_hours: 24,
  }).campaign.id;
  earning(treasury, "fund", treasuryOwned, { confirmed: true });
  const reserved = wallet(treasury).reserved_diamonds,
    remaining = wallet(treasury).available_diamonds;
  assert.equal(reserved, 8);
  assert.equal(
    execute("burn", String(remaining + 1)).code,
    "INSUFFICIENT_TREASURY_FUNDS",
  );
  assert.equal(
    execute("transfer", String(remaining + 1)).code,
    "INSUFFICIENT_TREASURY_FUNDS",
  );
  assert.equal(wallet(treasury).reserved_diamonds, reserved);
  assertSupply();
  pass(
    "concurrent transfers conserve balances and cannot spend genuine participant/fee escrow reserved in the treasury wallet",
  );
  const refundOp = randomUUID();
  const refundAmount = Math.min(10, wallet(treasury).available_diamonds);
  const beforeRefund = wallet(treasury).available_diamonds;
  sql(
    `select earning_command(${q(admin)},'fee_refund',${q(first)},${json({ amount: refundAmount, reason: "Audited exceptional platform fee refund", operation_id: refundOp })})`,
  );
  assert.equal(
    wallet(treasury).available_diamonds,
    beforeRefund - refundAmount,
  );
  assert.equal(wallet(treasury).reserved_diamonds, reserved);
  assertSupply();
  const funds = wallet(treasury).available_diamonds;
  const race = await Promise.all([
    parallel(statement("burn", String(funds))),
    parallel(
      `select earning_command(${q(admin)},'fee_refund',${q(first)},${json({ amount: funds, reason: "Concurrent exceptional fee refund", operation_id: randomUUID() })})`,
    ),
  ]);
  assert.equal(
    race.filter(
      (x) =>
        x.ok &&
        (x.out.includes("saved") || JSON.parse(x.out.split("\n").at(-1)).ok),
    ).length,
    1,
  );
  assert.equal(wallet(treasury).available_diamonds, 0);
  assert.equal(wallet(treasury).reserved_diamonds, reserved);
  assertSupply();
  pass(
    "exceptional refunds use only available treasury funds and race safely with burns, preserving participant liabilities",
  );
  collect();
  const beforeFailure = wallet(treasury);
  sql(
    `create function reject_treasury_test_credit() returns trigger language plpgsql as $$begin if new.user_id=${q(admin)}::uuid and new.available_diamonds>old.available_diamonds then raise exception 'Synthetic credit failure';end if;return new;end$$;create trigger reject_test_credit before update on diamond_wallets for each row execute function reject_treasury_test_credit()`,
  );
  const failed = execute("transfer", "1");
  assert.equal(failed.code, "OPERATION_FAILED");
  assert.deepEqual(wallet(treasury), beforeFailure);
  sql("drop trigger reject_test_credit on diamond_wallets");
  assertSupply();
  for (const table of [
    "platform_wallet_operations",
    "platform_wallet_attempts",
    "campaign_user_audit_events",
    "admin_audit_logs",
  ])
    assert.throws(() => sql(`delete from ${table}`), /Immutable history/);
  assert.ok(
    Number(
      sql(
        "select count(*) from platform_wallet_attempts where outcome='rejected'",
      ),
    ) > 10,
  );
  assert.ok(
    Number(
      sql(
        "select count(*) from admin_audit_logs where action_type like 'platform_wallet_%' and outcome='rejected'",
      ),
    ) > 5,
  );
  assert.equal(
    sql(
      "select count(*) from platform_wallet_operations o where not exists(select 1 from platform_wallet_attempts a where a.transaction_id=o.id and a.outcome='success')",
    ),
    "0",
  );
  const view = snap();
  assert.equal(view.personalUserId, admin);
  assert.equal(view.lifetimeFees, "667");
  assert.equal(wallet(historicalTreasury).available_diamonds, 22);
  assert.equal(wallet(historicalCreator).reserved_diamonds, 50);
  assert.equal(
    view.history.some((r) => r.action === "community_fee"),
    true,
  );
  assert.ok(view.audit.length > 0);
  // A dedicated treasury identity can be blocked from ordinary user actions
  // while incoming fees and primary-admin treasury management remain available.
  sql(`insert into restrictions(user_id) values(${q(treasury)})`);
  assert.throws(
    () => earning(treasury, "community_quote", null, {}),
    /Account restricted/,
  );
  const isolatedBefore = wallet(treasury).available_diamonds;
  collect();
  assert.equal(wallet(treasury).available_diamonds, isolatedBefore + 215);
  assert.equal(execute("transfer", "1").ok, true);
  assert.equal(execute("burn", "1").ok, true);
  assert.equal(wallet(treasury).reserved_diamonds, reserved);
  assertSupply();
  assert.equal(
    execute("burn", "1", randomUUID(), { treasury: admin }).code,
    "TREASURY_CHANGED",
  );
  earning(admin, "pricing", null, { ...pricing, platform_user_id: admin });
  assert.equal(
    execute("burn", "1", randomUUID(), { treasury: admin }).code,
    "SEPARATE_TREASURY_REQUIRED",
  );
  assertSupply();
  pass(
    "atomic rollback on credit failure, immutable success/failure audit, exact history/fee totals, restricted treasury identity compatibility, source binding and no personal-wallet burning",
  );
  console.log(`PASS: ${checks} treasury database scenario groups`);
} finally {
  db = "postgres";
  sql(`drop database ${name} with(force)`);
}
