import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import assert from "node:assert/strict";
if (process.env.CAMPAIGNS_TEST_TARGET !== "disposable-local-postgres")
  throw Error("Set CAMPAIGNS_TEST_TARGET=disposable-local-postgres");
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
  "-c",
  `set request.jwt.claims='{"role":"service_role"}';`,
];
function sql(query) {
  const r = spawnSync(
    "/usr/lib/postgresql/18/bin/psql",
    [...args(), "-c", query],
    { env, encoding: "utf8", timeout: 30000 },
  );
  if (r.status) throw Error(r.stderr);
  return r.stdout.trim();
}
function parallel(query) {
  return new Promise((resolve, reject) => {
    const p = spawn(
      "/usr/lib/postgresql/18/bin/psql",
      [...args(), "-c", query],
      { env },
    );
    let out = "",
      err = "";
    p.stdout.on("data", (x) => (out += x));
    p.stderr.on("data", (x) => (err += x));
    p.on("error", reject);
    p.on("close", (code) => resolve({ ok: code === 0, out: out.trim(), err }));
  });
}
const q = (v) => `'${String(v).replaceAll("'", "''")}'`,
  json = (v) => `${q(JSON.stringify(v))}::jsonb`;
const treasurySecurity = process.env.CAMPAIGNS_INCLUDE_TREASURY_SECURITY === "true";
const financialActions = new Set(["pricing", "fee_refund", "approve_campaign", "reject_campaign", "refund"]);
const cmd = (u, a, id = null, v = {}) =>
  treasurySecurity && financialActions.has(a)
    ? `set request.jwt.claims=${q(JSON.stringify({role:"authenticated",sub:u,aal:"aal2",exp:Math.floor(Date.now()/1000)+3600,amr:[{method:"totp",timestamp:Math.floor(Date.now()/1000)}]}))};select earning_financial_command(${q(a)},${id?q(id):"null"},${json(v)})`
    : `select earning_command(${q(u)},${q(a)},${id ? q(id) : "null"},${json(v)})`;
const run = (...a) => JSON.parse(sql(cmd(...a)));
const file = (p) => sql(readFileSync(p, "utf8"));
const reject = (query, re) => assert.throws(() => sql(query), re);
assert.equal(sql("show data_directory"), "/tmp/earning-pg/data");
assert.equal(sql("show listen_addresses"), "");
const name = `campaign_${randomUUID().replaceAll("-", "")}`;
sql(`create database ${name}`);
db = name;
let checks = 0;
const pass = (m) => {
  checks++;
  console.log(`PASS: ${m}`);
};
try {
  file("tests/sql/campaigns_bootstrap.sql");
  const adminSql = readFileSync(
    "supabase/migrations/202610300007_admin_moderator_rbac.sql",
    "utf8",
  );
  sql(
    adminSql.slice(
      adminSql.indexOf(
        "create or replace function public.admin_adjust_diamonds(",
      ),
      adminSql.indexOf(
        "create or replace view public.leaderboard_earning_events",
      ),
    ),
  );
  file("supabase/migrations/202611090001_x_social_task.sql");

  const legacyPaid = randomUUID(),
    legacyPending = randomUUID(),
    legacyReviewer = randomUUID(),
    legacyAdjustment = randomUUID(),
    legacyPendingSubmission = randomUUID();
  sql(`insert into auth.users(id) values(${q(legacyPaid)}),(${q(legacyPending)}),(${q(legacyReviewer)});
   insert into diamond_wallets(user_id,available_diamonds) values(${q(legacyPaid)},10),(${q(legacyPending)},0);
   insert into admin_reward_adjustments(id,idempotency_key,user_id,actor_user_id,adjustment_type,diamond_delta,reason) values(${q(legacyAdjustment)},${q(randomUUID())},${q(legacyPaid)},${q(legacyReviewer)},'support_compensation',10,'Historical approved legacy X reward');
   insert into social_task_submissions(task_id,user_id,post_id,post_url,x_username,confirmed_follow,confirmed_post,reward_diamonds,status,reviewed_at,reviewed_by,reward_adjustment_id)
   values('x_follow_promote',${q(legacyPaid)},'90001','https://x.com/legacy/status/90001','legacy',true,true,10,'approved',clock_timestamp(),${q(legacyReviewer)},${q(legacyAdjustment)});
   insert into social_task_submissions(id,task_id,user_id,post_id,post_url,x_username,confirmed_follow,confirmed_post,reward_diamonds)
   values(${q(legacyPendingSubmission)},'x_follow_promote',${q(legacyPending)},'90002','https://x.com/pending/status/90002','pending',true,true,10)`);
  const legacySnapshot = () =>
    sql(
      `select jsonb_build_array((select jsonb_agg(to_jsonb(s) order by id) from social_task_submissions s),(select jsonb_agg(to_jsonb(w) order by user_id) from diamond_wallets w where user_id in(${q(legacyPaid)},${q(legacyPending)})),(select jsonb_agg(to_jsonb(a) order by id) from admin_reward_adjustments a))`,
    );
  const legacyBefore = legacySnapshot();
  file("supabase/migrations/202611130001_tasks_quests_community.sql");
  assert.equal(legacySnapshot(), legacyBefore);
  assert.equal(sql("select count(*) from earning_entitlements"), "0");
  file("supabase/migrations/202611130003_campaign_notifications.sql");
  if (process.env.CAMPAIGNS_INCLUDE_PLATFORM_WALLET === "true") {
    sql(
      "alter table admin_audit_logs add column outcome text not null default 'success' check(outcome in ('success','rejected')); alter table admin_audit_logs add constraint production_staff_audit_role check(actor_role in ('super_admin','moderator'))",
    );
    file("supabase/migrations/202611130004_platform_diamond_wallet.sql");
  }

  if (treasurySecurity) file("supabase/migrations/202611130005_treasury_access_visibility.sql");
  const addUser = (balance = 1000) => {
    const id = randomUUID();
    sql(
      `insert into auth.users(id,email_confirmed_at) values(${q(id)},clock_timestamp());insert into diamond_wallets(user_id,available_diamonds) values(${q(id)},${balance})`,
    );
    return id;
  };
  const admin = addUser(),
    mod = addUser(),
    creator = addUser(),
    treasury = addUser(0),
    participant = addUser(0),
    other = addUser();
  sql(
    `insert into admin_staff_roles values(${q(admin)},'super_admin'),(${q(mod)},'moderator')`,
  );

  sql(
    `select social_review(${q(admin)},${q(legacyPendingSubmission)},'approve',null)`,
  );
  reject(
    `select social_review(${q(admin)},${q(legacyPendingSubmission)},'approve',null)`,
    /already reviewed/,
  );
  assert.equal(
    sql(
      `select available_diamonds from diamond_wallets where user_id=${q(legacyPending)}`,
    ),
    "10",
  );
  sql(`select earning_legacy_lifecycle(${q(admin)},'archive')`);
  reject(
    `select social_set_open(${q(admin)},'x_follow_promote',true)`,
    /Restore legacy task/,
  );
  sql(
    `select earning_legacy_lifecycle(${q(admin)},'restore');select social_set_open(${q(admin)},'x_follow_promote',true)`,
  );
  assert.equal(sql("select count(*) from social_task_submissions"), "2");
  pass(
    "migration preserves historical approved/pending X evidence, balances and adjustments; legacy review pays once and archive/restore retains history",
  );
  const seed = JSON.parse(sql(`select earning_seed_quest(${q(admin)})`)),
    quest = seed.campaign.id;
  assert.equal(seed.campaign.quest_number, 1);
  assert.equal(seed.campaign.max_per_user, 80);
  assert.equal(seed.campaign.status, "draft");
  reject(`select earning_seed_quest(${q(admin)})`, /already exists/);
  run(admin, "open", quest);
  const opened = sql(
    `select first_opened_at from earning_campaigns where id=${q(quest)}`,
  );
  const reqs = JSON.parse(
    sql(
      `select jsonb_agg(to_jsonb(r) order by position) from earning_requirements r where campaign_id=${q(quest)}`,
    ),
  );
  const subscribe = (u, plan, offset = 0, status = "approved") => {
    const intent = randomUUID(),
      sig = randomUUID();
    sql(
      `insert into payment_intents values(${q(intent)},${q(u)},${q(plan)},${q(status)});insert into crypto_payments values(${q(sig)},${q(intent)},${q(u)},${q(status)},clock_timestamp()+interval '${offset} seconds',clock_timestamp()+interval '${offset} seconds')`,
    );
    return sig;
  };
  for (const [plan, reward] of Object.entries({
    starter: 20,
    basic: 30,
    pro: 40,
    business: 45,
    elite: 50,
  })) {
    const u = addUser(0);
    run(u, "join", quest);
    subscribe(u, plan);
    run(u, "refresh", quest);
    assert.equal(
      sql(`select sum(amount) from earning_entitlements where user_id=${q(u)}`),
      String(reward),
    );
  }
  run(participant, "join", quest);
  subscribe(participant, "elite", -3600);
  subscribe(participant, "elite", 0, "rejected");
  run(participant, "refresh", quest);
  assert.equal(
    sql(
      `select count(*) from earning_entitlements where user_id=${q(participant)}`,
    ),
    "0",
  );
  subscribe(participant, "starter");
  run(participant, "refresh", quest);
  subscribe(participant, "elite");
  await Promise.all(
    Array.from({ length: 5 }, () =>
      parallel(cmd(participant, "refresh", quest)),
    ),
  );
  assert.equal(
    sql(
      `select sum(amount) from earning_entitlements where user_id=${q(participant)}`,
    ),
    "50",
  );
  pass(
    "all five purchase tiers, pre-launch/unverified exclusions and concurrent upgrade difference capped at 50",
  );
  for (let i = 0; i < 5; i++) {
    const u = addUser();
    sql(
      `insert into referral_relationships values(${q(participant)},${q(u)},clock_timestamp(),'active');insert into chat_reward_requests(user_id,chat_request_id,status,reward_diamonds,completed_at) values(${q(u)},${q(randomUUID())},'completed',1,clock_timestamp())`,
    );
    run(participant, "refresh", quest);
    assert.equal(
      sql(
        `select coalesce(sum(amount),0) from earning_entitlements where user_id=${q(participant)} and requirement_id=${q(reqs[1].id)}`,
      ),
      i < 4 ? "0" : "20",
    );
  }
  pass(
    "referrals use new verified attributed accounts and eligible chats; exactly 20 at five",
  );
  run(participant, "submit", quest, {
    requirement_id: reqs[2].id,
    proof: {
      x_post_url: "https://x.com/member/status/12345",
      x_username: "member",
    },
  });
  const submission = sql(
    `select id from earning_submissions where user_id=${q(participant)}`,
  );
  run(admin, "close", quest);
  run(mod, "review", submission, { decision: "approved" });
  assert.equal(
    sql(
      `select sum(amount) from earning_entitlements where user_id=${q(participant)}`,
    ),
    "80",
  );
  const entitlement = sql(
    `select id from earning_entitlements where user_id=${q(participant)} order by amount limit 1`,
  );
  reject(cmd(other, "claim", entitlement), /Entitlement not found/);
  const claims = await Promise.all(
    Array.from({ length: 8 }, () =>
      parallel(cmd(participant, "claim", entitlement)),
    ),
  );
  assert.ok(claims.every((x) => x.ok));
  assert.equal(
    sql(
      `select count(*) from earning_claims where entitlement_id=${q(entitlement)}`,
    ),
    "1",
  );
  run(admin, "delete", quest);
  for (const id of sql(
    `select id from earning_entitlements where user_id=${q(participant)}`,
  ).split("\n"))
    run(participant, "claim", id);
  assert.equal(
    sql(
      `select available_diamonds from diamond_wallets where user_id=${q(participant)}`,
    ),
    "80",
  );
  run(admin, "restore", quest);
  run(admin, "open", quest);
  assert.equal(
    sql(`select first_opened_at from earning_campaigns where id=${q(quest)}`),
    opened,
  );
  pass(
    "post-close manual review, 80 maximum, concurrent claim exactly once, ownership, safe deletion and original reopening time",
  );
  const pricing = {
    enabled: true,
    fee_bps: 3000,
    packages: [
      {
        id: "basic",
        name: "Basic",
        reward: 5,
        requirements: "Original sponsored post with disclosure",
        enabled: true,
      },
      {
        id: "extended",
        name: "Extended",
        reward: 10,
        requirements: "Detailed original community feedback",
        enabled: true,
      },
    ],
    allowed_types: ["sponsored_post", "community_feedback"],
    min_participants: 1,
    max_participants: 1000,
    durations: [24, 48],
    max_funding: 1000000,
    platform_user_id: treasury,
  };
  reject(cmd(mod, "pricing", null, pricing), /Staff permission|PRIMARY_ADMIN_REQUIRED/);
  run(admin, "pricing", null, pricing);
  const quote = (u = creator, quantity = 10, package_id = "basic") =>
    run(u, "community_quote", null, {
      title: "Community feedback campaign",
      description: "Provide useful independent community feedback",
      instructions:
        "Original feedback, appropriate disclosure, public link and X username",
      destination_url: "https://x.com/AiearnChat",
      category: "sponsored_post",
      quantity,
      package_id,
      duration_hours: 24,
    });
  for (const [n, pkg, expected] of [
    [10, "basic", 72],
    [10, "extended", 143],
    [20, "extended", 286],
  ]) {
    const x = quote(creator, n, pkg);
    assert.equal(x.quote.total, expected);
    assert.equal(x.quote.quantity, n);
  }
  const camp = quote().campaign.id;
  const baseline = sql(
    "select sum(available_diamonds+reserved_diamonds) from diamond_wallets",
  );
  const funding = await Promise.all(
    Array.from({ length: 8 }, () =>
      parallel(cmd(creator, "fund", camp, { confirmed: true })),
    ),
  );
  assert.ok(funding.every((x) => x.ok));
  assert.equal(
    sql(
      `select count(*) from community_transfers where campaign_id=${q(camp)}`,
    ),
    "1",
  );
  assert.equal(
    sql(
      `select available_diamonds from diamond_wallets where user_id=${q(creator)}`,
    ),
    "928",
  );
  run(admin, "approve_campaign", camp);
  assert.equal(
    sql(
      `select available_diamonds from diamond_wallets where user_id=${q(treasury)}`,
    ),
    "22",
  );
  pass(
    "integer 72/143/286 quotes, moderator pricing denial, concurrent funding once and fee recognition at activation",
  );
  const cr = sql(
    `select id from earning_requirements where campaign_id=${q(camp)}`,
  );
  run(participant, "join", camp);
  run(participant, "submit", camp, {
    requirement_id: cr,
    proof: {
      public_url: "https://x.com/member/status/45678",
      x_username: "member",
      response: "Original disclosed feedback",
    },
  });
  const cs = sql(
    `select id from earning_submissions where campaign_id=${q(camp)}`,
  );
  reject(
    cmd(creator, "review", cs, { decision: "approved" }),
    /Staff permission|PRIMARY_ADMIN_REQUIRED/,
  );
  run(mod, "review", cs, { decision: "approved" });
  const ce = sql(
    `select id from earning_entitlements where campaign_id=${q(camp)}`,
  );
  const cc = await Promise.all(
    Array.from({ length: 8 }, () => parallel(cmd(participant, "claim", ce))),
  );
  assert.ok(cc.every((x) => x.ok));
  assert.equal(
    sql(`select paid from community_funding where campaign_id=${q(camp)}`),
    "5",
  );
  run(admin, "close", camp);
  sql(
    `update earning_participations set reserved_until=clock_timestamp()-interval '1 second' where campaign_id=${q(camp)}`,
  );
  run(admin, "refund", camp, { reason: "Unused reward refund" });
  assert.equal(
    sql(`select escrow from community_funding where campaign_id=${q(camp)}`),
    "0",
  );
  assert.equal(
    sql(`select refunded from community_funding where campaign_id=${q(camp)}`),
    "45",
  );
  run(admin, "fee_refund", camp, {
    amount: 10,
    reason: "Audited exceptional refund",
    operation_id: "11111111-1111-4111-8111-111111111111",
  });
  run(admin, "fee_refund", camp, {
    amount: 10,
    reason: "Audited exceptional refund",
    operation_id: "11111111-1111-4111-8111-111111111111",
  });
  assert.equal(
    sql(
      `select fee_refunded from community_funding where campaign_id=${q(camp)}`,
    ),
    "10",
  );
  assert.equal(
    sql(
      "select sum(available_diamonds+reserved_diamonds) from diamond_wallets",
    ),
    baseline,
  );
  const rejected = quote().campaign.id;
  run(creator, "fund", rejected, { confirmed: true });
  run(admin, "reject_campaign", rejected, { reason: "Campaign not approved" });
  assert.equal(
    sql(
      `select refunded=total and escrow=0 from community_funding where campaign_id=${q(rejected)}`,
    ),
    "t",
  );
  pass(
    "community payout once, conserved supply, unused-budget refund, idempotent treasury fee refund and full rejection refund",
  );
  const one = quote(creator, 1).campaign.id;
  run(creator, "fund", one, { confirmed: true });
  run(admin, "approve_campaign", one);
  const joins = await Promise.all(
    [participant, other].map((u) => parallel(cmd(u, "join", one))),
  );
  assert.equal(joins.filter((x) => x.ok).length, 1);
  run(admin, "pricing", null, { ...pricing, fee_bps: 2000 });
  assert.equal(
    sql(
      `select snapshot->>'fee_bps' from community_funding where campaign_id=${q(camp)}`,
    ),
    "3000",
  );
  reject(
    cmd(admin, "pricing", null, { ...pricing, fee_bps: 10000 }),
    /check constraint/,
  );
  reject(
    cmd(admin, "pricing", null, { ...pricing, allowed_types: ["like"] }),
    /check constraint/,
  );
  reject(
    `set role authenticated;select earning_command(${q(participant)},'claim',${q(ce)},'{}')`,
    /permission denied/,
  );
  reject(
    `set role authenticated;select * from earning_entitlements`,
    /permission denied/,
  );
  const snap = JSON.parse(
    sql(`select earning_snapshot(${q(participant)},'claims')`),
  );
  assert.ok(snap.campaigns.length);
  assert.equal(snap.reviews.length, 0);
  pass(
    "concurrent slot capacity, immutable pricing snapshots, invalid fees/policy gates, direct RPC/table denial and owner history",
  );

  const manual = {
    title: "Official feedback task",
    description: "Please provide useful feedback",
    instructions: "Public proof for manual review",
    audience: "everyone",
    max_per_user: 10,
    requirements: [
      {
        title: "Original feedback",
        type: "custom_manual",
        reward: 10,
        config: { proof_fields: ["public_url"] },
      },
    ],
  };
  const create = (values = manual) =>
    run(admin, "create_task", null, values).campaign.id;
  const manualId = create();
  run(admin, "edit", manualId, { ...manual, title: "Edited feedback draft" });
  run(admin, "open", manualId);
  reject(cmd(admin, "edit", manualId, manual), /Only unpublished drafts/);
  const mr = sql(
    `select id from earning_requirements where campaign_id=${q(manualId)}`,
  );
  run(other, "join", manualId);
  reject(
    cmd(other, "submit", manualId, {
      requirement_id: mr,
      proof: { public_url: "javascript:alert(1)" },
    }),
    /Invalid public URL/,
  );
  run(other, "submit", manualId, {
    requirement_id: mr,
    proof: { public_url: "https://example.com/proof" },
  });
  const ms = sql(
    `select id from earning_submissions where campaign_id=${q(manualId)}`,
  );
  const conflicting = await Promise.all([
    parallel(cmd(admin, "review", ms, { decision: "approved" })),
    parallel(
      cmd(mod, "review", ms, {
        decision: "rejected",
        reason: "Unverifiable proof",
      }),
    ),
  ]);
  assert.equal(conflicting.filter((x) => x.ok).length, 1);
  const msStatus = sql(
    `select status from earning_submissions where id=${q(ms)}`,
  );
  assert.equal(
    sql(
      `select count(*) from earning_entitlements where campaign_id=${q(manualId)}`,
    ),
    msStatus === "approved" ? "1" : "0",
  );
  const subscriberId = create({ ...manual, audience: "subscribers" });
  run(admin, "open", subscriberId);
  const free = addUser(0);
  reject(cmd(free, "join", subscriberId), /participant ineligible/);
  sql(
    `insert into user_subscriptions values(${q(free)},'starter','active',clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour')`,
  );
  run(free, "join", subscriberId);
  const sr = sql(
    `select id from earning_requirements where campaign_id=${q(subscriberId)}`,
  );
  run(free, "submit", subscriberId, {
    requirement_id: sr,
    proof: { public_url: "https://example.com/subscriber" },
  });
  const ss = sql(
    `select id from earning_submissions where campaign_id=${q(subscriberId)}`,
  );
  run(admin, "review", ss, { decision: "approved" });
  sql(
    `update user_subscriptions set status='expired',expires_at=clock_timestamp()-interval '1 second' where user_id=${q(free)}`,
  );
  const se = sql(
    `select id from earning_entitlements where campaign_id=${q(subscriberId)}`,
  );
  run(free, "claim", se);
  assert.equal(
    sql(
      `select available_diamonds from diamond_wallets where user_id=${q(free)}`,
    ),
    "10",
  );
  pass(
    "draft editing/freeze, invalid proof, conflicting concurrent reviews, subscriber-only server eligibility and earned claim after subscription expiration",
  );
  const capId = create({ ...manual, budget: 10 });
  run(admin, "open", capId);
  const capReq = sql(
    `select id from earning_requirements where campaign_id=${q(capId)}`,
  );
  for (const u of [participant, other]) {
    run(u, "join", capId);
    run(u, "submit", capId, {
      requirement_id: capReq,
      proof: { public_url: `https://example.com/${u}` },
    });
  }
  const capSubs = sql(
    `select id from earning_submissions where campaign_id=${q(capId)}`,
  ).split("\n");
  const capReviews = await Promise.all(
    capSubs.map((id) =>
      parallel(cmd(admin, "review", id, { decision: "approved" })),
    ),
  );
  assert.equal(capReviews.filter((x) => x.ok).length, 1);
  assert.equal(
    sql(`select entitled from earning_campaigns where id=${q(capId)}`),
    "10",
  );
  pass("concurrent official issuance respects the campaign budget");
  // Advancing a deadline in this disposable database exercises enforcement without waiting.
  const exp = create();
  run(admin, "open", exp);
  run(other, "join", exp);
  const er = sql(
    `select id from earning_requirements where campaign_id=${q(exp)}`,
  );
  run(other, "submit", exp, {
    requirement_id: er,
    proof: { public_url: "https://example.com/timely" },
  });
  sql(
    `update earning_campaigns set ends_at=clock_timestamp() where id=${q(exp)}`,
  );
  reject(cmd(participant, "join", exp), /Campaign closed/);
  reject(cmd(admin, "open", exp), /cannot reopen/);
  const expSub = sql(
    `select id from earning_submissions where campaign_id=${q(exp)}`,
  );
  run(admin, "review", expSub, { decision: "approved" });
  sql("select earning_expire()");
  sql("select earning_expire()");
  assert.equal(
    sql(
      `select count(*) from user_notifications where recipient_user_id=${q(other)} and title='Campaign closed' and message like 'Official feedback task%'`,
    ),
    "1",
  );
  const exEnt = sql(
    `select id from earning_entitlements where campaign_id=${q(exp)}`,
  );
  run(other, "claim", exEnt);
  pass(
    "database deadline rejects participation/reopening, permits timely review/claims, and expiry notifications occur once",
  );
  // Funding races across different campaigns must lock the same authoritative wallet.
  const poor = addUser(100);
  const p1 = quote(poor).campaign.id,
    p2 = quote(poor).campaign.id;
  const races = await Promise.all(
    [p1, p2].map((id) => parallel(cmd(poor, "fund", id, { confirmed: true }))),
  );
  assert.equal(races.filter((x) => x.ok).length, 1);
  assert.equal(
    sql(
      `select available_diamonds from diamond_wallets where user_id=${q(poor)}`,
    ),
    "37",
  );
  const liabilities = quote().campaign.id;
  run(creator, "fund", liabilities, { confirmed: true });
  run(admin, "approve_campaign", liabilities);
  run(other, "join", liabilities);
  reject(cmd(admin, "refund", liabilities), /Close campaign/);
  const lr = sql(
    `select id from earning_requirements where campaign_id=${q(liabilities)}`,
  );
  run(other, "submit", liabilities, {
    requirement_id: lr,
    proof: {
      public_url: "https://example.com/liability",
      x_username: "member",
      response: "Original public response",
    },
  });
  run(admin, "close", liabilities);
  reject(cmd(admin, "refund", liabilities), /Unresolved submissions/);
  const ls = sql(
    `select id from earning_submissions where campaign_id=${q(liabilities)}`,
  );
  run(admin, "review", ls, { decision: "approved" });
  run(admin, "refund", liabilities);
  assert.equal(
    sql(
      `select escrow from community_funding where campaign_id=${q(liabilities)}`,
    ),
    "5",
  );
  const le = sql(
    `select id from earning_entitlements where campaign_id=${q(liabilities)}`,
  );
  run(other, "claim", le);
  assert.equal(
    sql(
      `select escrow from community_funding where campaign_id=${q(liabilities)}`,
    ),
    "0",
  );
  reject(
    cmd(mod, "fee_refund", camp, {
      amount: 1,
      reason: "Unauthorized fee refund",
      operation_id: randomUUID(),
    }),
    /Staff permission|PRIMARY_ADMIN_REQUIRED/,
  );
  pass(
    "different-campaign concurrent overspending rejected, unresolved review blocks refund, outstanding approved escrow survives unused refund, moderator refund denial",
  );
  const slot = quote(creator, 1).campaign.id;
  run(creator, "fund", slot, { confirmed: true });
  run(admin, "approve_campaign", slot);
  run(participant, "join", slot);
  sql(
    `update earning_participations set reserved_until=clock_timestamp()-interval '1 second' where campaign_id=${q(slot)}`,
  );
  run(other, "join", slot);
  const slotReq = sql(
    `select id from earning_requirements where campaign_id=${q(slot)}`,
  );
  reject(
    cmd(participant, "submit", slot, {
      requirement_id: slotReq,
      proof: {
        public_url: "https://example.com/late",
        x_username: "member",
        response: "Late submission",
      },
    }),
    /reservation expired/,
  );
  assert.equal(
    sql(
      "select coalesce(sum(available_delta+reserved_delta+counterparty_available_delta),0) from community_transfers",
    ),
    "0",
  );
  const adminSnap = JSON.parse(
    sql(`select earning_snapshot(${q(admin)},'admin',${q(camp)})`),
  );
  assert.equal(adminSnap.analytics.escrowReconciled, true);
  assert.equal(adminSnap.analytics.fundingConserved, true);
  assert.ok(adminSnap.transferRecords.length);
  const creatorSnap = JSON.parse(
    sql(`select earning_snapshot(${q(creator)},'created',${q(camp)})`),
  );
  assert.equal(creatorSnap.submissionRecords.length, 0);
  assert.equal(creatorSnap.transferRecords.length, 0);
  const notifications = JSON.parse(
    sql(`select admin_navigation_notification_counts(${q(admin)})`),
  );
  assert.ok(notifications.communityTasks > 0);
  assert.ok(notifications.socialTasks > 0);
  sql(
    `select admin_mark_navigation_notifications_read(${q(admin)},'communityTasks')`,
  );
  assert.equal(
    JSON.parse(sql(`select admin_navigation_notification_counts(${q(admin)})`))
      .communityTasks,
    0,
  );
  assert.equal(sql("select count(*) from broadcast_notifications"), "1");
  const purchase = subscribe(participant, "business");
  sql(
    `update crypto_payments set status='rejected' where signature=${q(purchase)}`,
  );
  assert.ok(
    Number(
      sql(
        `select count(*) from earning_investigations where payment_signature=${q(purchase)}`,
      ),
    ) > 0,
  );
  pass(
    "abandoned slots expire, balanced double-entry transfers, escrow reconciliation, creator privacy, unread counters, one Quest broadcast and reversal investigation",
  );

  const probe = addUser(0);
  run(probe, "join", quest);
  for (const bad of [
    "email",
    "chat",
    "restricted",
    "invalidated",
    "old_account",
  ]) {
    const u = addUser();
    sql(
      `insert into referral_relationships values(${q(probe)},${q(u)},clock_timestamp(),${q(bad === "invalidated" ? "invalidated" : "active")})`,
    );
    if (bad !== "chat")
      sql(
        `insert into chat_reward_requests(user_id,chat_request_id,status,reward_diamonds,completed_at) values(${q(u)},${q(randomUUID())},'completed',1,clock_timestamp())`,
      );
    if (bad === "email")
      sql(`update auth.users set email_confirmed_at=null where id=${q(u)}`);
    if (bad === "restricted") sql(`insert into restrictions values(${q(u)})`);
    if (bad === "old_account")
      sql(
        `update auth.users set created_at=clock_timestamp()-interval '1 day' where id=${q(u)}`,
      );
  }
  run(probe, "refresh", quest);
  assert.equal(
    sql(
      `select current_value from earning_progress where requirement_id=${q(reqs[1].id)} and user_id=${q(probe)}`,
    ),
    "0",
  );
  const proofSlot = quote(creator, 1).campaign.id;
  run(creator, "fund", proofSlot, { confirmed: true });
  run(admin, "approve_campaign", proofSlot);
  run(participant, "join", proofSlot);
  const proofReq = sql(
    `select id from earning_requirements where campaign_id=${q(proofSlot)}`,
  );
  run(participant, "submit", proofSlot, {
    requirement_id: proofReq,
    proof: {
      public_url: "https://example.com/pending-slot",
      x_username: "member",
      response: "Timely proof reserves funding",
    },
  });
  sql(
    `update earning_participations set reserved_until=clock_timestamp()-interval '1 second' where campaign_id=${q(proofSlot)}`,
  );
  reject(cmd(other, "join", proofSlot), /All reward slots/);
  reject(
    cmd(admin, "fee_refund", camp, {
      amount: 11,
      reason: "Audited exceptional refund",
      operation_id: "11111111-1111-4111-8111-111111111111",
    }),
    /Idempotency key conflict/,
  );
  pass(
    "email, chat, restriction, invalidated and pre-launch referral exclusions; pending proof keeps its slot after reservation expiry; conflicting fee-refund replay denied",
  );

  const appealCampaign = quote(creator, 1).campaign.id;
  run(creator, "fund", appealCampaign, { confirmed: true });
  run(admin, "approve_campaign", appealCampaign);
  run(participant, "join", appealCampaign);
  const appealReq = sql(
    `select id from earning_requirements where campaign_id=${q(appealCampaign)}`,
  );
  run(participant, "submit", appealCampaign, {
    requirement_id: appealReq,
    proof: {
      public_url: "https://example.com/appeal",
      x_username: "member",
      response: "Proof for appeal handling",
    },
  });
  const appealSub = sql(
    `select id from earning_submissions where campaign_id=${q(appealCampaign)}`,
  );
  run(admin, "review", appealSub, {
    decision: "rejected",
    reason: "Proof could not be verified",
  });
  sql(
    `update earning_participations set reserved_until=clock_timestamp()-interval '1 second' where campaign_id=${q(appealCampaign)}`,
  );
  run(other, "join", appealCampaign);
  reject(
    cmd(participant, "appeal", appealSub, {
      reason: "Request a second independent review",
    }),
    /All reward slots/,
  );
  run(admin, "close", appealCampaign);
  sql(
    `update earning_participations set reserved_until=clock_timestamp()-interval '1 second' where campaign_id=${q(appealCampaign)}`,
  );
  run(admin, "refund", appealCampaign);
  reject(
    cmd(participant, "appeal", appealSub, {
      reason: "Request a second independent review",
    }),
    /escrow no longer backs appeal/,
  );
  pass(
    "rejected-proof appeals cannot overbook replaced slots or create unfunded liabilities after a refund",
  );

  reject(
    cmd(admin, "pricing", null, { ...pricing, minimum_reward: 6 }),
    /Invalid package/,
  );
  run(admin, "pricing", null, { ...pricing, moderator_reviews: false });
  const permissionTask = create();
  run(admin, "open", permissionTask);
  run(other, "join", permissionTask);
  const permissionReq = sql(
    `select id from earning_requirements where campaign_id=${q(permissionTask)}`,
  );
  run(other, "submit", permissionTask, {
    requirement_id: permissionReq,
    proof: { public_url: "https://example.com/permission" },
  });
  const permissionSub = sql(
    `select id from earning_submissions where campaign_id=${q(permissionTask)}`,
  );
  reject(
    cmd(mod, "review", permissionSub, { decision: "approved" }),
    /Staff permission|PRIMARY_ADMIN_REQUIRED/,
  );
  run(admin, "review", permissionSub, { decision: "approved" });
  run(admin, "pricing", null, {
    ...pricing,
    moderator_reviews: true,
    packages: pricing.packages.map((p) => ({
      ...p,
      proof_fields: ["public_url"],
    })),
  });
  const customProof = quote().campaign.id;
  assert.equal(
    sql(
      `select config->'proof_fields' from earning_requirements where campaign_id=${q(customProof)}`,
    ),
    '["public_url"]',
  );
  pass(
    "admin-configurable minimum rewards, required package proof fields and moderator review permissions are enforced server-side",
  );

  const resumable = quote(creator, 1).campaign.id;
  run(creator, "fund", resumable, { confirmed: true });
  run(admin, "approve_campaign", resumable);
  const activation = sql(
    `select first_opened_at from earning_campaigns where id=${q(resumable)}`,
  );
  const expiry = sql(
    `select ends_at from earning_campaigns where id=${q(resumable)}`,
  );
  run(mod, "pause", resumable);
  run(admin, "open", resumable);
  assert.equal(
    sql(
      `select count(*) from community_transfers where campaign_id=${q(resumable)} and event='fee'`,
    ),
    "1",
  );
  assert.equal(
    sql(
      `select first_opened_at from earning_campaigns where id=${q(resumable)}`,
    ),
    activation,
  );
  assert.equal(
    sql(`select ends_at from earning_campaigns where id=${q(resumable)}`),
    expiry,
  );
  run(admin, "close", resumable);
  run(admin, "refund", resumable);
  reject(cmd(admin, "open", resumable), /cannot resume after refund/);
  pass(
    "community pause/resume retains original duration, recognizes the fee once and blocks reopening after reward refunds",
  );
  if (process.env.CAMPAIGNS_INCLUDE_PLATFORM_WALLET !== "true")
    file("supabase/migrations/202611110006_historical_diamond_mint_totals.sql");
  file("supabase/migrations/202611130002_campaign_supply_reservations.sql");
  // Fixture seed balances are attributed to historical chat mints, not campaign activity.
  sql(
    `insert into eligible_chat_earning_events(eligible_diamonds) select sum(available_diamonds+reserved_diamonds)-(select coalesce(sum(diamond_delta),0) from admin_reward_adjustments) from diamond_wallets`,
  );
  const supply = JSON.parse(sql("select get_public_roadmap_supply()"));
  assert.equal(supply.status, "verified");
  assert.equal(
    BigInt(supply.totalSupply),
    BigInt(supply.circulatingSupply) + BigInt(supply.stakedLocked),
  );
  assert.equal(
    BigInt(supply.stakedLocked),
    BigInt(sql("select sum(escrow) from community_funding")),
  );
  assert.equal(
    BigInt(supply.lifetimeMinted),
    BigInt(
      sql(
        "select sum(available_diamonds+reserved_diamonds) from diamond_wallets",
      ),
    ),
  );
  pass(
    "actual public supply RPC includes community reservations once and reconciles minted minus burned against available plus locked",
  );
  console.log(`PASS: ${checks} transactional scenario groups`);
} finally {
  db = "postgres";
  sql(`drop database ${name} with(force)`);
}
