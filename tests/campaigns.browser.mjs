import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { browser, setup, origin, id, rid, fits } from "./helpers/campaign-browser.mjs";
await mkdir("docs/campaigns-evidence", { recursive: true });
try {
  for (const width of [320, 390, 768, 1280])
    for (const dark of [false, true]) {
      const t = await setup(width, dark);
      try {
        await t.page.goto(origin + "/earn-more");
        await t.page
          .getByRole("heading", { name: "Community Tasks", exact: true })
          .waitFor()
          .catch(async (e) => {
            console.log(await t.page.locator("body").innerText());
            console.log(t.state.errors);
            throw e;
          });
        const headings = await t.page
          .locator(
            ".earn-hub-section>h3,.earn-hub-section .campaign-section-head h3",
          )
          .allTextContents();
        assert.deepEqual(headings, [
          "Games",
          "AI EARN Tasks & Quests",
          "Community Tasks",
        ]);
        assert.equal(
          await t.page
            .getByRole("heading", { name: "Predict Number", exact: true })
            .count(),
          1,
        );
        assert.equal(
          await t.page
            .getByRole("heading", { name: "Diamond Flip", exact: true })
            .count(),
          1,
        );
        await t.page
          .getByRole("link", { name: "View Quest", exact: true })
          .waitFor();
        await fits(t.page);
        await t.page
          .getByRole("link", { name: "Create Task", exact: true })
          .click();
        await t.page
          .getByLabel("Task category")
          .waitFor()
          .catch(async (e) => {
            console.log(t.page.url(), await t.page.locator("body").innerText());
            console.log(t.state.errors);
            throw e;
          });
        await fits(t.page);
        await t.page
          .getByRole("button", { name: "Continue", exact: true })
          .click();
        await t.page
          .getByLabel("Task title", { exact: true })
          .fill("Community feedback campaign");
        await t.page
          .getByLabel("Target X account or public destination")
          .fill("https://x.com/AiearnChat");
        await t.page
          .getByLabel("Description", { exact: true })
          .fill("Provide independent community feedback.");
        await t.page
          .getByLabel("Deliverables, participant requirements and instructions")
          .fill(
            "Write original public feedback and include appropriate disclosure.",
          );
        await t.page
          .getByRole("button", { name: "Review exact quote" })
          .click();
        await t.page
          .getByRole("heading", { name: "Confirm funding" })
          .waitFor();
        assert.equal(
          await t.page
            .getByRole("button", { name: "Fund 72 Diamonds" })
            .isDisabled(),
          true,
        );
        assert.equal(
          t.state.calls.filter((c) => c.action === "fund").length,
          0,
        );
        await fits(t.page);
        await t.page.evaluate(() => window.scrollTo(0, 0));
        await t.page.screenshot({
          path: `docs/campaigns-evidence/create-${width}-${dark ? "dark" : "light"}.png`,
          fullPage: true,
        });
        assert.deepEqual(t.state.errors, []);
        console.log(
          `PASS: ${width}px ${dark ? "dark" : "light"} landing order, games, creation, quote confirmation and no overflow`,
        );
      } finally {
        await t.context.close();
      }
    }
  const t = await setup();
  try {
    await t.page.goto(origin + `/earn-more/campaigns/${id}`);
    await t.page
      .getByRole("button", { name: "Join campaign", exact: true })
      .click();
    await t.page
      .getByLabel("x post url", { exact: true })
      .fill("https://x.com/member/status/12345");
    await t.page.getByLabel("x username", { exact: true }).fill("member");
    await t.page.getByRole("button", { name: "Submit for review" }).click();
    await t.page.getByText("Status: pending", { exact: true }).waitFor();
    assert.equal(
      t.state.calls.find((c) => c.action === "submit").values.proof.x_username,
      "member",
    );
    t.state.c.entitlements = [{ id: rid, amount: 10, claimed: false }];
    t.state.c.display_status = "expired";
    await t.page
      .getByRole("button", { name: "Refresh status", exact: true })
      .click();
    await t.page.getByRole("button", { name: "Claim 10 Diamonds" }).click();
    await t.page.getByText("10 ◆ claimed", { exact: true }).waitFor();
    assert.equal(t.state.calls.filter((c) => c.action === "claim").length, 1);
    console.log(
      "PASS: join, lightweight evidence, pending review and earned claim after expiry",
    );
  } finally {
    await t.context.close();
  }
  for (const width of [320, 1280]) {
   for (const dark of [false, true]) {
    const t = await setup(width, dark);
    t.state.pricing.enabled = false;
    t.state.pricing.platform_user_id = null;
    let nextPricingFailure = null;
    await t.context.route("**/api/admin/campaigns", async (route) => {
      if (route.request().method() === "POST" && route.request().postDataJSON()?.action === "pricing" && nextPricingFailure) {
        const failure = nextPricingFailure;
        nextPricingFailure = null;
        return route.fulfill({ status: failure.status, json: { code: failure.code, message: failure.message } });
      }
      return route.fallback();
    });
    try {
      await t.page.goto(origin + "/admin/community-tasks");
      await t.page
        .getByRole("heading", { name: "Community pricing configuration" })
        .waitFor();
      assert.equal(await t.page.getByText(/Policy authorization reference/).count(), 0);
      await t.page.getByLabel("Platform fee (basis points; 3000 = 30%)").waitFor();
      await t.page.getByLabel("Duration options (hours, comma separated)").waitFor();
      await t.page.getByLabel("Reward packages (versioned JSON)").waitFor();
      await t.page.getByRole("checkbox", { name: "community feedback" }).waitFor();
      const savePricing = t.page.getByRole("button", { name: "Save audited pricing version" });
      assert.equal(await savePricing.count(), 1);
      assert.equal(await savePricing.evaluate((button) => button.previousElementSibling?.classList.contains("admin-actions")), true);
      const pricingForm = t.page.locator("form.card").filter({ hasText: "Community pricing configuration" });
      const enableFunding = pricingForm.getByRole("checkbox", { name: "Enable new community funding" });
      const treasuryId = pricingForm.getByLabel("Platform wallet user UUID");
      await enableFunding.check();
      await treasuryId.fill("");
      await savePricing.click();
      await pricingForm.getByText("Configure a separate platform treasury account before enabling new community funding.", { exact: true }).waitFor();
      assert.equal(t.state.calls.filter((call) => call.action === "pricing").length, 0, "missing treasury is rejected before API mutation");
      await treasuryId.fill("44444444-4444-4444-8444-444444444444");
      nextPricingFailure = { status: 403, code: "FRESH_MFA_REQUIRED", message: "Fresh authenticator verification required" };
      await savePricing.click();
      await t.page.getByText(/Status refresh confirms the requested settings were not saved/i).waitFor();
      assert.equal(t.state.pricing.enabled, false, "failed activation leaves funding disabled");
      await savePricing.click();
      await t.page.getByText(/Status refresh confirms the requested pricing settings are saved and community funding is enabled/).waitFor();
      assert.equal(t.state.pricing.enabled, true, "receipt recovery confirms enabled state after response");
      await enableFunding.uncheck();
      await savePricing.click();
      await t.page.getByText(/community funding remains disabled/).waitFor();
      assert.equal(t.state.pricing.enabled, false, "deactivation is confirmed from refreshed status");
      await enableFunding.check();
      nextPricingFailure = { status: 401, code: "AUTH_REQUIRED", message: "Authentication required" };
      await savePricing.click();
      await t.page.getByText(/session expired/i).waitFor();
      assert.equal(t.state.pricing.enabled, false, "expired session cannot enable funding");
      await fits(t.page);
      await t.page.goto(origin + "/admin/social-tasks");
      await t.page
        .getByRole("button", { name: "Create Quest", exact: true })
        .click();
      await t.page
        .getByLabel("Title", { exact: true })
        .fill("Future configurable Quest");
      await t.page
        .getByLabel("Description", { exact: true })
        .fill("New campaign configured from the dashboard.");
      await t.page.getByRole("button", { name: "Add requirement" }).click();
      assert.equal(await t.page.locator("fieldset").count(), 2);
      await t.page
        .getByRole("button", { name: "Preview", exact: true })
        .click();
      await fits(t.page);
      await t.page.evaluate(() => window.scrollTo(0, 0));
      await t.page.screenshot({
        path: `docs/campaigns-evidence/admin-${width}-${dark ? "dark" : "light"}.png`,
        fullPage: true,
      });
      console.log(
        `PASS: ${width}px ${dark ? "dark" : "light"} community pricing form and reusable Quest builder`,
      );
    } finally {
      await t.context.close();
    }
   }
  }

  const legacy = await setup();
  try {
    await legacy.context.route("**/api/admin/campaigns", async (route) => {
      if (
        route.request().method() === "POST" &&
        route.request().postDataJSON().action === "legacy_hide"
      )
        return route.fulfill({
          status: 403,
          json: {
            code: "MFA_REQUIRED",
            message: "Verify your admin authenticator to continue.",
          },
        });
      return route.fallback();
    });
    await legacy.page.goto(origin + "/admin/social-tasks");
    const legacyCard = legacy.page
      .locator("section.card")
      .filter({ has: legacy.page.getByText("X SOCIAL TASK", { exact: true }) });
    await legacyCard.getByRole("button", { name: "Hide", exact: true }).click();
    await legacy.page
      .getByRole("dialog", { name: "Verify admin MFA" })
      .waitFor();
    assert.equal(
      await legacy.page
        .getByLabel("Authenticator code", { exact: true })
        .isVisible(),
      true,
    );
    console.log(
      "PASS: legacy X lifecycle reuses its existing admin MFA challenge",
    );
  } finally {
    await legacy.context.close();
  }
} finally {
  await browser.close();
}
