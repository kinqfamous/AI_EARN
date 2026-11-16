// Loopback-only UI fixtures. No real treasury action or external service call.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(
  process.env.PLATFORM_WALLET_BROWSER_MODULE || "playwright"
);
const origin =
  process.env.PLATFORM_WALLET_TEST_ORIGIN || "http://127.0.0.1:3107";
assert.ok(["localhost", "127.0.0.1"].includes(new URL(origin).hostname));
const browser = await chromium.launch({ headless: true });
const actor = "11111111-1111-4111-8111-111111111111",
  treasury = "22222222-2222-4222-8222-222222222222",
  factor = "33333333-3333-4333-8333-333333333333";
const user = {
  id: actor,
  email: "treasury-ui@example.test",
  email_confirmed_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  aud: "authenticated",
  role: "authenticated",
  user_metadata: { username: "treasury_admin" },
  app_metadata: { provider: "email", providers: ["email"] },
  factors: [
    {
      id: factor,
      factor_type: "totp",
      status: "verified",
      friendly_name: "Admin authenticator",
    },
  ],
};
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
const session = () => ({
  access_token: `${b64({ alg: "HS256" })}.${b64({ sub: actor, role: "authenticated", aal: "aal2", amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) }], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 })}.fixture`,
  refresh_token: "fixture-refresh",
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  token_type: "bearer",
  user,
});
const pricing = {
  id: 1,
  enabled: true,
  fee_bps: 3000,
  packages: [
    {
      id: "basic",
      name: "Basic",
      reward: 5,
      requirements: "Original disclosed feedback",
      enabled: true,
    },
  ],
  allowed_types: ["community_feedback"],
  durations: [24, 48],
  min_participants: 1,
  max_participants: 100,
  max_funding: 1000000,
  platform_user_id: treasury,
};
async function setup(width = 1280, dark = false, role = "super_admin") {
  const context = await browser.newContext({
    viewport: { width, height: 1000 },
    colorScheme: dark ? "dark" : "light",
    reducedMotion: "reduce",
  });
  await context.addInitScript(
    ({ s, dark }) => {
      localStorage.setItem("aiearn-supabase-session", JSON.stringify(s));
      localStorage.setItem("aiearn-theme", dark ? "dark" : "light");
    },
    { s: session(), dark },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const state = {
    available: 215,
    visibility: "private",
    burned: 0,
    personal: 0,
    mode: "success",
    failMfa: false,
    posts: [],
    auth: [],
    receipts: new Map(),
    errors: [],
    treasuryReads: 0,
  };
  page.on("pageerror", (e) => state.errors.push(e.message));
  const snapshot = (id) => ({
    balanceVisibility: state.visibility,
    configured: true,
    treasuryUserId: treasury,
    personalUserId: actor,
    available: String(state.available),
    reserved: "50",
    lifetimeFees: "215",
    lifetimeFeeRefunds: "0",
    lifetimeTransfers: String(state.personal),
    lifetimeBurns: String(state.burned),
    history: [...state.receipts.values()],
    audit: [],
    hasMore: false,
    receipt: state.receipts.get(id) ?? null,
  });
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.pathname.startsWith("/auth/v1/")) {
      state.auth.push(url.pathname);
      if (url.pathname.endsWith("/verify") && state.failMfa)
        return route.fulfill({
          status: 422,
          json: {
            code: "mfa_verification_failed",
            msg: "Invalid authenticator code",
          },
          headers: { "access-control-allow-origin": "*" },
        });
      const body = url.pathname.endsWith("/user")
        ? user
        : url.pathname.endsWith("/challenge")
          ? {
              id: "44444444-4444-4444-8444-444444444444",
              type: "totp",
              expires_at: Math.floor(Date.now() / 1000) + 300,
            }
          : session();
      return route.fulfill({
        json: body,
        headers: { "access-control-allow-origin": "*" },
      });
    }
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/admin/access")
      return route.fulfill({ json: { role, aal2: true } });
    if (url.pathname === "/api/earn-more/notifications")
      return route.fulfill({
        json: { hasUnreadEarnMore: false, activities: [] },
      });
    if (url.pathname === "/api/admin/navigation-notifications")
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
    if (url.pathname === "/api/diamonds")
      return route.fulfill({
        json: {
          totalDiamonds: String(state.personal),
          availableDiamonds: String(state.personal),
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
            serverTime: new Date().toISOString(),
          },
        },
      });
    if (url.pathname === "/api/admin/campaigns")
      return route.fulfill({
        json: {
          campaigns: [],
          hasMore: false,
          serverTime: new Date().toISOString(),
          pricing,
          reviews: [],
          refunds: [],
          counts: {
            campaigns: 0,
            official: 0,
            quest: 0,
            community: 0,
            refunds: 0,
          },
          analytics: { minted: 0, revenue: 215, escrow: 500, paid: 0 },
          audit: [],
        },
      });
    if (url.pathname === "/api/public/platform-wallet/balance")
      return route.fulfill({
        json: {
          available: String(state.available),
          reserved: "50",
          total: String(state.available + 50),
          asOf: new Date().toISOString(),
        },
      });
    if (url.pathname === "/api/admin/platform-wallet") {
      if (request.method() === "GET") {
        state.treasuryReads++;
        if (url.searchParams.has("operationId") && state.mode === "outage")
          return route.fulfill({ status: 503, json: { code: "UNAVAILABLE" } });
        return route.fulfill({
          json: snapshot(url.searchParams.get("operationId")),
        });
      }
      const v = request.postDataJSON();
      state.posts.push(v);
      if (v.action === "set_visibility") {
        state.visibility = v.visibility;
        return route.fulfill({
          json: {
            ok: true,
            visibility: v.visibility,
            operationId: v.operationId,
          },
        });
      }
      if (state.mode === "outage") return route.abort("failed");
      let receipt = state.receipts.get(v.operationId);
      if (!receipt) {
        state.available -= Number(v.amount);
        if (v.action === "burn") state.burned += Number(v.amount);
        else state.personal += Number(v.amount);
        receipt = {
          id: "55555555-5555-4555-8555-555555555555",
          operation_id: v.operationId,
          treasury_user_id: treasury,
          action: v.action,
          amount: v.amount,
          actor_user_id: actor,
          created_at: new Date().toISOString(),
          reason: v.reason,
          destination_user_id: v.action === "transfer" ? actor : null,
        };
        state.receipts.set(v.operationId, receipt);
      }
      if (state.mode === "lost_response") return route.abort("failed");
      return route.fulfill({ json: { ok: true, transaction: receipt } });
    }
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
    return route.continue();
  });
  await page.goto(
    origin +
      (role === "moderator"
        ? "/moderator/community-tasks"
        : "/admin/community-tasks"),
  );
  await page.locator(".management-page").waitFor();
  if (role === "super_admin")
    await page
      .getByRole("heading", { name: "Platform Wallet", exact: true })
      .waitFor();
  return { page, context, state };
}
async function review(t, action = "transfer", amount = "10") {
  await t.page.getByLabel("Platform Wallet action").selectOption(action);
  await t.page.getByLabel("Whole diamonds", { exact: true }).fill(amount);
  await t.page
    .getByLabel("Treasury action reason", { exact: true })
    .fill("Reviewed available treasury holdings");
  await t.page
    .getByRole("button", {
      name:
        action === "burn" ? "Review Burn Diamonds" : "Review Transfer Diamonds",
      exact: true,
    })
    .click();
  await t.page
    .getByRole("region", { name: "Confirm Platform Wallet action" })
    .waitFor();
}
async function authorize(t, action = "transfer") {
  await t.page
    .getByRole("checkbox", {
      name:
        action === "burn"
          ? "I understand this burn permanently destroys the stated treasury diamonds."
          : "I confirm the amount and transfer to my personal wallet.",
    })
    .check();
  await t.page
    .getByLabel("Fresh authenticator code", { exact: true })
    .fill("123456");
  await t.page
    .getByRole("button", {
      name:
        action === "burn"
          ? "Verify MFA and Permanently Burn"
          : "Verify MFA and Transfer",
      exact: true,
    })
    .click();
}
const fits = async (page) =>
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
    "horizontal overflow",
  );
await mkdir("docs/platform-wallet-evidence", { recursive: true });
try {
  for (const width of [320, 390, 768, 1280])
    for (const dark of [false, true]) {
      const t = await setup(width, dark);
      try {
        await review(t, "burn", "5");
        assert.equal(t.state.posts.length, 0);
        await fits(t.page);
        const confirm = t.page.getByRole("button", {
          name: "Verify MFA and Permanently Burn",
          exact: true,
        });
        assert.equal(await confirm.isDisabled(), true);
        await t.page
          .getByText("This cannot be undone.", { exact: false })
          .waitFor();
        assert.equal(
          await t.page
            .getByLabel("Fresh authenticator code", { exact: true })
            .isVisible(),
          true,
        );
        if ([320, 1280].includes(width))
          await t.page.locator(".platform-wallet-panel").screenshot({
            path: `docs/platform-wallet-evidence/burn-${width}-${dark ? "dark" : "light"}.png`,
          });
        assert.deepEqual(t.state.errors, []);
        console.log(
          `PASS: ${width}px ${dark ? "dark" : "light"} treasury statistics, irreversible confirmation, MFA gate and no overflow`,
        );
      } finally {
        await t.context.close();
      }
    }
  const transfer = await setup();
  try {
    await review(transfer);
    await authorize(transfer);
    await transfer.page
      .getByRole("status")
      .filter({ hasText: "Transferred 10 diamonds." })
      .waitFor();
    assert.equal(transfer.state.posts.length, 1);
    assert.equal(transfer.state.personal, 10);
    assert.equal(transfer.state.burned, 0);
    assert.equal("destinationUserId" in transfer.state.posts[0], false);
    assert.equal(
      transfer.state.auth.filter((p) => p.endsWith("/verify")).length,
      1,
    );
    console.log(
      "PASS: transfer challenges fresh MFA, binds no arbitrary destination and confirms exact receipt",
    );
  } finally {
    await transfer.context.close();
  }
  const burn = await setup();
  try {
    await review(burn, "burn", "15");
    await authorize(burn, "burn");
    await burn.page
      .getByRole("status")
      .filter({ hasText: "Burned 15 diamonds." })
      .waitFor();
    assert.equal(burn.state.posts.length, 1);
    assert.equal(burn.state.burned, 15);
    assert.equal(burn.state.personal, 0);
    console.log(
      "PASS: explicit treasury burn confirms one receipt without crediting the personal wallet",
    );
  } finally {
    await burn.context.close();
  }
  const mfa = await setup();
  try {
    mfa.state.failMfa = true;
    await review(mfa);
    await authorize(mfa);
    await mfa.page.locator(".platform-wallet-panel [role=alert]").waitFor();
    assert.equal(mfa.state.posts.length, 0);
    assert.equal(mfa.state.available, 215);
    console.log("PASS: MFA verification failure sends no financial request");
  } finally {
    await mfa.context.close();
  }
  const lost = await setup();
  try {
    lost.state.mode = "lost_response";
    await review(lost);
    await authorize(lost);
    await lost.page
      .getByRole("status")
      .filter({ hasText: "Transferred 10 diamonds." })
      .waitFor();
    assert.equal(lost.state.posts.length, 1);
    assert.equal(lost.state.receipts.size, 1);
    console.log(
      "PASS: a lost success response recovers the immutable receipt without another transfer",
    );
  } finally {
    await lost.context.close();
  }
  const retry = await setup();
  try {
    retry.state.mode = "outage";
    await review(retry);
    await authorize(retry);
    await retry.page.locator(".platform-wallet-panel [role=alert]").waitFor();
    const original = retry.state.posts[0].operationId;
    await retry.page.reload();
    await retry.page
      .getByRole("region", { name: "Confirm Platform Wallet action" })
      .waitFor();
    assert.equal(
      await retry.page
        .getByLabel("Fresh authenticator code", { exact: true })
        .inputValue(),
      "",
    );
    assert.equal(
      await retry.page
        .getByRole("button", { name: "Verify MFA and Transfer", exact: true })
        .isDisabled(),
      true,
    );
    retry.state.mode = "success";
    await retry.page
      .getByRole("button", { name: "Check operation status", exact: true })
      .click();
    await retry.page
      .getByRole("status")
      .filter({ hasText: "No completed transaction is recorded" })
      .waitFor();
    await authorize(retry);
    await retry.page
      .getByRole("status")
      .filter({ hasText: "Transferred 10 diamonds." })
      .waitFor();
    assert.equal(retry.state.posts[1].operationId, original);
    assert.equal(retry.state.receipts.size, 1);
    console.log(
      "PASS: pending operation survives reload, clears OTP/confirmation and retries with the same idempotency key",
    );
  } finally {
    await retry.context.close();
  }
  const policy = await setup(390);
  try {
    const controls = policy.page.getByRole("region", {
      name: "Treasury balance visibility",
    });
    for (const mode of ["public", "staff", "private"]) {
      await controls.getByLabel("Who can view the balance?").selectOption(mode);
      await controls
        .getByLabel("Reason", { exact: true })
        .fill("Reviewed publication policy change");
      await controls.getByRole("checkbox").check();
      await controls.getByLabel("Visibility authenticator code").fill("123456");
      await controls
        .getByRole("button", { name: "Save balance visibility", exact: true })
        .click();
      await controls.getByText(`Current: ${mode}.`, { exact: false }).waitFor();
      assert.equal(policy.state.visibility, mode);
      assert.equal(policy.state.personal, 0);
      assert.equal(policy.state.burned, 0);
    }
    assert.equal(
      policy.state.auth.filter((p) => p.endsWith("/verify")).length,
      3,
    );
    assert.deepEqual(policy.state.errors, []);
    console.log(
      "PASS: primary visibility control explicitly confirms each mode with fresh MFA and never moves funds",
    );
  } finally {
    await policy.context.close();
  }
  for (const width of [320, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
    });
    const page = await context.newPage();
    let published = false;
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/public/platform-wallet/balance")
        return route.fulfill(
          published
            ? {
                json: {
                  available: "215",
                  reserved: "50",
                  total: "265",
                  asOf: new Date().toISOString(),
                },
              }
            : { status: 404, json: { code: "BALANCE_UNAVAILABLE" } },
        );
      if (url.origin !== origin) return route.abort();
      return route.continue();
    });
    try {
      await page.goto(origin + "/treasury");
      await page
        .getByText("Treasury balance is unavailable for this visitor.")
        .waitFor();
      assert.equal(await page.getByText("215", { exact: true }).count(), 0);
      published = true;
      await page.getByRole("button", { name: "Refresh balance" }).click();
      await page.getByText("215", { exact: true }).waitFor();
      assert.equal(
        await page.getByRole("button", { name: /transfer|burn|save/i }).count(),
        0,
      );
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      );
      await page.screenshot({
        path: `docs/platform-wallet-evidence/public-treasury-${width}.png`,
        fullPage: true,
      });
      published = false;
      await page.getByRole("button", { name: "Refresh balance" }).click();
      await page
        .getByText("Treasury balance is unavailable for this visitor.")
        .waitFor();
      assert.equal(await page.getByText("215", { exact: true }).count(), 0);
      console.log(
        `PASS: ${width}px anonymous treasury shows only published aggregates, clears revoked balance and has no financial controls`,
      );
    } finally {
      await context.close();
    }
  }
  const mod = await setup(390, false, "moderator");
  try {
    assert.equal(await mod.page.locator(".platform-wallet-panel").count(), 0);
    assert.equal(mod.state.treasuryReads, 0);
    console.log(
      "PASS: moderator operations never render or fetch Platform Wallet controls",
    );
  } finally {
    await mod.context.close();
  }
} finally {
  await browser.close();
}
