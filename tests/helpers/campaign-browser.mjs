// Loopback-only UI fixtures. No remote calls, database writes, or real financial actions.
import assert from "node:assert/strict";
const { chromium } = await import(
  process.env.CAMPAIGNS_BROWSER_MODULE || "playwright"
);
const origin = process.env.CAMPAIGNS_TEST_ORIGIN || "http://127.0.0.1:3107";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(origin).hostname));
const browser = await chromium.launch({ headless: true });
const id = "11111111-1111-4111-8111-111111111111",
  rid = "22222222-2222-4222-8222-222222222222",
  uid = "33333333-3333-4333-8333-333333333333";
const now = new Date().toISOString(),
  later = new Date(Date.now() + 86400000).toISOString();
const user = {
  id: uid,
  email: "campaign-ui@example.test",
  email_confirmed_at: now,
  created_at: now,
  role: "authenticated",
  aud: "authenticated",
  user_metadata: { username: "campaign_ui" },
  app_metadata: { provider: "email", providers: ["email"] },
};
const encode = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
const session = {
  access_token: `${encode({ alg: "HS256" })}.${encode({ sub: uid, role: "authenticated", aal: "aal2", exp: Math.floor(Date.now() / 1000) + 86400 })}.test`,
  refresh_token: "local-only",
  expires_at: Math.floor(Date.now() / 1000) + 86400,
  user,
};
const pricing = {
  id: 1,
  enabled: true,
  fee_bps: 3000,
  packages: [
    {
      id: "basic",
      name: "Basic",
      reward: 5,
      requirements: "Original disclosed sponsored post",
      enabled: true,
    },
    {
      id: "extended",
      name: "Extended",
      reward: 10,
      requirements: "Detailed independent community feedback",
      enabled: true,
    },
  ],
  allowed_types: ["sponsored_post", "independent_review", "community_feedback"],
  durations: [24, 48, 72, 168],
  min_participants: 1,
  max_participants: 1000,
  max_funding: 1000000,
  platform_user_id: uid,
};
const base = {
  id,
  kind: "quest",
  quest_number: 1,
  title: "Quest 001 — Grow with AI EARN",
  description: "Subscribe, invite five verified users, and post about AI EARN.",
  instructions: "Complete each independently verified requirement.",
  audience: "everyone",
  category: "social_submission",
  status: "open",
  display_status: "open",
  max_per_user: 80,
  budget: null,
  max_participants: null,
  ends_at: later,
  first_opened_at: now,
  hidden: false,
  archived: false,
  deleted_at: null,
  creator_name: "campaign_creator",
  destination_url: "https://x.com/AiearnChat",
  participation: null,
  progress: [],
  submissions: [],
  entitlements: [],
  funding: null,
  reserved_slots: 0,
  approved_completions: 0,
  requirements: [
    {
      id: rid,
      title: "Post about AI EARN on X",
      type: "social_submission",
      reward: 10,
      config: {
        proof_fields: ["x_post_url", "x_username"],
        instructions:
          "Create an original post, tag @AiearnChat, and include promotional disclosure.",
      },
    },
  ],
};
const community = {
  ...base,
  id: "44444444-4444-4444-8444-444444444444",
  kind: "community",
  quest_number: null,
  title: "Community feedback campaign",
  category: "sponsored_post",
  max_per_user: 5,
  funding: {
    total: 72,
    fee: 22,
    budget: 50,
    reward: 5,
    quantity: 10,
    escrow: 50,
    paid: 0,
    refunded: 0,
    duration_hours: 24,
  },
  requirements: [{ ...base.requirements[0], reward: 5 }],
};
const activities = [
  {
    id: "predict_number",
    activity_type: "game",
    display_name: "Predict Number",
    description: "Existing prediction game",
    route: "/earn-more/predict-number",
    enabled: true,
  },
  {
    id: "diamond_flip",
    activity_type: "game",
    display_name: "Diamond Flip",
    description: "Existing Diamond Flip game",
    route: "/earn-more/diamond-flip",
    enabled: true,
    configuration: { state: "active" },
  },
];
async function setup(width = 1280, dark = false, role = "super_admin", metadata = {}) {
  const fixtureUser = { ...user, user_metadata: { ...user.user_metadata, ...metadata } };
  const fixtureSession = { ...session, user: fixtureUser };
  const context = await browser.newContext({
    viewport: { width, height: 1000 },
    reducedMotion: "reduce",
    colorScheme: dark ? "dark" : "light",
  });
  await context.addInitScript(
    ({ session, dark }) => {
      localStorage.setItem("aiearn-supabase-session", JSON.stringify(session));
      localStorage.setItem("aiearn-theme", dark ? "dark" : "light");
    },
    { session: fixtureSession, dark },
  );
  const state = {
    c: structuredClone(base),
    adminCampaigns: [structuredClone({ ...base, status: "draft", display_status: "draft", first_opened_at: null })],
    pricing: structuredClone(pricing), calls: [], errors: [],
  };
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => state.errors.push(e.message));
  await context.route("**/*", async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    if (u.pathname.startsWith("/auth/v1/"))
      return route.fulfill({
        json: u.pathname.endsWith("/user") ? fixtureUser : fixtureSession,
        headers: { "access-control-allow-origin": "*" },
      });
    if (u.origin !== origin) return route.abort();
    if (u.pathname === "/api/earn-more/notifications")
      return route.fulfill({
        json: { hasUnreadEarnMore: false, activities: [] },
      });
    if (u.pathname === "/api/admin/navigation-notifications")
      return route.fulfill({
        json: {
          counts: {
            withdrawals: 0,
            payments: 0,
            socialTasks: 0,
            prediction: 0,
            communityTasks: 0,
          },
        },
      });
    if (u.pathname === "/api/admin/social-tasks")
      return route.fulfill({
        json: {
          task: {
            id: "x_follow_promote",
            title: "Follow & Promote AI EARN",
            reward_diamonds: "10",
            minimum_followers: 100,
            is_open: true,
          },
          counts: {
            total: 0,
            pending: 0,
            approved: 0,
            rejected: 0,
            awarded: "0",
          },
          submissions: [],
          hasMore: false,
        },
      });
    if (u.pathname === "/api/admin/access")
      return route.fulfill({ json: { role, aal2: true } });
    if (u.pathname === "/api/diamonds")
      return route.fulfill({
        json: {
          totalDiamonds: "1000",
          availableDiamonds: "1000",
          reservedDiamonds: "0",
          activity: [],
          subscriptions: [],
          chatEntitlements: {
            activeSubscriptions: [],
            activeSubscriptionCount: 0,
            isFreeFallback: true,
            dailyChats: 0,
            dailyChatLimit: 7,
            remainingRewardSlots: 7,
            dailyDiamondPotential: 7,
            eligibleDiamondsPerChat: 1,
            policyActive: true,
            serverTime: now,
          },
        },
      });
    if (u.pathname === "/api/earn-more")
      return route.fulfill({
        json: {
          enabled: true,
          serverTime: now,
          platformFeeBps: 3000,
          activities,
          round: null,
          recentRound: null,
          currentEntries: [],
          currentEntryCount: "0",
          terms: null,
          termsAccepted: false,
          availableDiamonds: "1000",
          hasPaidMembership: false,
          unclaimedDiamonds: "0",
          unclaimedCount: 0,
        },
      });
    if (u.pathname === "/api/social-tasks")
      return route.fulfill({
        json: {
          tasks: [
            {
              id: "x_follow_promote",
              title: "Follow & Promote AI EARN",
              description: "The existing official X task",
              reward_diamonds: "10",
              minimum_followers: 100,
              is_open: true,
              submission: null,
            },
          ],
        },
      });
    if (
      u.pathname === "/api/campaigns" ||
      u.pathname === "/api/admin/campaigns"
    ) {
      if (req.method() === "POST") {
        const body = req.postDataJSON();
        state.calls.push(body);
        if (body.action === "pricing") state.pricing = { ...state.pricing, ...body.values, id: state.pricing.id + 1 };
        if (body.action === "community_quote")
          return route.fulfill({
            json: {
              result: {
                campaign: { ...community, status: "draft" },
                quote: community.funding,
              },
            },
          });
        if (body.action === "join")
          state.c.participation = { reserved_until: later };
        if (["delete", "restore"].includes(body.action)) {
          const campaign = state.adminCampaigns.find((item) => item.id === body.id);
          if (campaign) {
            campaign.deleted_at = body.action === "delete" ? now : null;
            campaign.hidden = body.action === "delete";
            campaign.status = body.action === "delete" ? "closed" : "draft";
            campaign.display_status = campaign.status;
          }
        }
        if (body.action === "submit")
          state.c.submissions = [
            { id: rid, requirement_id: rid, status: "pending", reason: null },
          ];
        if (body.action === "claim")
          state.c.entitlements = state.c.entitlements.map((e) => ({
            ...e,
            claimed: true,
          }));
        return route.fulfill({ json: { result: { saved: true } } });
      }
      const campaigns =
        u.searchParams.get("kind") === "community"
          ? [community]
          : u.pathname.includes("/admin/")
            ? state.adminCampaigns
            : [state.c];
      return route.fulfill({
        json: {
          campaigns,
          hasMore: false,
          serverTime: now,
          pricing: state.pricing,
          reviews: [],
          refunds: [],
          counts: {
            campaigns: 1,
            official: 0,
            quest: 0,
            community: 0,
            refunds: 0,
          },
          analytics: { minted: 0, revenue: 0, escrow: 0, paid: 0 },
          audit: [],
          participants: [],
          claimRecords: [],
          submissionRecords: [],
          transferRecords: [],
        },
      });
    }
    if (u.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
    return route.continue();
  });
  return { page, context, state };
}
const fits = async (page) =>
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
    "page has horizontal overflow",
  );

export { browser, setup, origin, id, rid, fits, community };
