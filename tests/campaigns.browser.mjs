import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { browser, setup, origin, id, rid, fits, community } from "./helpers/campaign-browser.mjs";
const evidenceDirectory = process.env.CAMPAIGNS_EVIDENCE_DIRECTORY ?? "docs/campaigns-evidence";
await mkdir(evidenceDirectory, { recursive: true });
try {
  for (const width of [320, 375, 390, 430, 768, 1024, 1440])
    for (const dark of [false, true]) {
      const t = await setup(width, dark);
      try {
        const longTitle = "Prompt Battle — Write a creative prompt that helps your community learn something new and share what they discover";
        await t.context.route("**/api/social-tasks", route => route.fulfill({ json: {
          tasks: [
            { id: "prompt-battle", title: longTitle, reward_diamonds: "20", is_open: false, submission: null },
            { id: "x_follow_promote", title: "Follow & Promote AI EARN", reward_diamonds: "10", is_open: false, submission: { status: "approved" } },
          ],
        } }));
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
            ".earn-hub > section > h3",
          )
          .allTextContents();
        assert.deepEqual(headings, [
          "Stake",
          "Games",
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
        const campaignIntro=t.page.locator('.campaign-section-head');
        const createCampaign=campaignIntro.getByRole('link',{name:'Create Campaign',exact:true});
        const introLayout=await campaignIntro.evaluate(node=>{
          const heading=node.querySelector('h4'),description=node.querySelector('p'),button=node.querySelector('.campaign-create-button');
          return {heading:heading.getBoundingClientRect().toJSON(),description:description.getBoundingClientRect().toJSON(),button:button.getBoundingClientRect().toJSON(),
            gridAreas:getComputedStyle(node).gridTemplateAreas};
        });
        assert.ok(introLayout.heading.y<introLayout.description.y);
        if(width<=640){
          assert.ok(introLayout.description.y<introLayout.button.y);
          const introWidth=await campaignIntro.evaluate(node=>node.getBoundingClientRect().width);
          assert.ok(Math.abs(introLayout.button.width-introWidth)<1);
        }else{
          assert.ok(Math.abs(introLayout.heading.y-introLayout.button.y)<12);
          assert.ok(introLayout.button.x>introLayout.heading.x);
          assert.ok(introLayout.description.y>introLayout.heading.y);
        }
        for(const label of ['My Created Tasks','My Participations','My Claims'])
          await t.page.getByRole('link',{name:label,exact:true}).waitFor();
        await t.page.getByRole("link", { name: "View Quest", exact: true }).waitFor();
        const taskRows = t.page.locator(
          '.earn-hub-section[aria-labelledby="earn-tasks-heading"] .earn-task-row',
        );
        await taskRows.first().waitFor();
        assert.equal(await taskRows.count(), 3);
        const promptBattle = taskRows.filter({ hasText: longTitle });
        assert.equal(await promptBattle.locator("h4").innerText(), longTitle);
        assert.equal(await promptBattle.locator(".earn-task-status").innerText(), "Unavailable");
        if (width === 320) assert.ok(await promptBattle.locator("h4").evaluate(node => node.offsetHeight > parseFloat(getComputedStyle(node).lineHeight) * 2));
        const completed = taskRows.filter({ hasText: "Follow & Promote AI EARN" });
        assert.equal(await completed.locator(".earn-task-status").innerText(), "Completed");
        assert.equal(await completed.getByRole("link").getAttribute("href"), "/earn-more/social/x_follow_promote");
        for (const row of await taskRows.all()) {
          assert.equal(await row.locator("h4").count(), 1);
          assert.equal(await row.getByRole("link").count(), 1);
          assert.equal(await row.locator(".earn-task-status").count(), 1);
          assert.equal(await row.locator(".card").count(), 0);
          assert.match(await row.locator(".earn-task-reward").innerText(), /(?:\+|Up to )\d+ ◆/);
          assert.doesNotMatch(await row.innerText(), /instructions|eligibility|submissions/i);
        }
        assert.equal(await t.page.locator(".earn-task-list").evaluate(node => getComputedStyle(node).gridTemplateColumns.split(" ").length), 1);
        assert.equal(await taskRows.first().locator("h4").evaluate(node => getComputedStyle(node).webkitLineClamp), "none");
        assert.equal(await taskRows.first().locator("h4").evaluate(node => getComputedStyle(node).overflowWrap), "anywhere");
        assert.equal(await taskRows.first().getByRole("link").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(255, 196, 0)");
        await t.page.getByRole("link", { name: "View Quest", exact: true }).click();
        await t.page.waitForURL(`**/earn-more/campaigns/${id}`);
        await t.page.goBack();
        await fits(t.page);
        await createCampaign.click();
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
          path: `${evidenceDirectory}/create-${width}-${dark ? "dark" : "light"}.png`,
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
      .getByLabel("X post URL", { exact: true })
      .fill("https://x.com/member/status/12345");
    await t.page.getByLabel("X username", { exact: true }).fill("member");
    await t.page.getByRole("button", { name: "Submit for Review" }).click();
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
  {
    const t = await setup();
    try {
      t.state.c.requirements = ["subscription_purchase", "referral_milestone", "internal_chat"].map((type, index) => ({
        ...t.state.c.requirements[0],
        id: `automatic-${index}`,
        type,
        title: `Fixture ${type}`,
        config: {},
      }));
      await t.page.goto(origin + `/earn-more/campaigns/${id}`);
      const automaticNotice = t.page.getByText("This activity is verified automatically. No proof submission is needed.");
      await automaticNotice.first().waitFor();
      assert.equal(await automaticNotice.count(), 3);
      assert.equal(await t.page.getByText(/Submission requirements are not configured/).count(), 0);
      assert.equal(await t.page.getByRole("button", { name: "Submit for Review" }).count(), 0);

      t.state.c.requirements[0] = {
        ...t.state.c.requirements[0],
        type: "social_submission",
        config: {},
      };
      await t.page.reload();
      await t.page.getByText(/Submission requirements are not configured/).waitFor();
      assert.equal(await t.page.getByRole("button", { name: "Submit for Review" }).count(), 0);
      console.log("PASS: automatic milestones avoid manual-proof warnings; manual tasks still reject missing proof configuration");
    } finally {
      await t.context.close();
    }
  }
  for (const width of [320, 390, 1280]) {
    const t = await setup(width);
    t.state.c = structuredClone({ ...community, participation: null });
    try {
      await t.page.goto(origin + `/earn-more/campaigns/${community.id}`);
      await t.page.getByText("Join this task first to reserve a participant slot.").waitFor();
      const submit = t.page.getByRole("button", { name: "Join task to reserve a slot" });
      assert.equal(await submit.isDisabled(), true, "proof cannot submit without a reservation");
      await t.page.getByLabel("X post URL", { exact: true }).fill("https://x.com/member/status/12345");
      await t.page.getByLabel("X username", { exact: true }).fill("member");
      await t.page.getByRole("button", { name: "Join campaign", exact: true }).click();
      await t.page.getByRole("button", { name: "Submit for Review" }).click();
      await t.page.getByText("Status: pending", { exact: true }).waitFor();
      assert.equal(t.state.calls.filter((call) => call.action === "submit").length, 1);
      assert.equal(t.state.calls.find((call) => call.action === "submit").values.proof.x_username, "member");
      await fits(t.page);
      assert.deepEqual(t.state.errors, []);
      console.log(`PASS: ${width}px community task join, retained proof, submit and pending status`);
    } finally {
      await t.context.close();
    }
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
        path: `${evidenceDirectory}/admin-${width}-${dark ? "dark" : "light"}.png`,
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

  const deletion = await setup();
  try {
    await deletion.page.goto(origin + "/admin/social-tasks");
    const activeQuest = deletion.page.locator(".campaign-admin > section.card:not(.campaign-deleted-section)").filter({
      has: deletion.page.getByRole("heading", { name: /^Quest 001/ }),
    });
    await activeQuest.getByRole("button", { name: "Delete", exact: true }).click();
    await deletion.page.getByRole("region", { name: "Confirm campaign action" }).getByRole("button", { name: "Confirm action" }).click();
    const deletedList = deletion.page.locator(".campaign-deleted-section");
    await deletedList.getByText("Quest 001", { exact: false }).waitFor();
    await activeQuest.waitFor({ state: "detached" });
    assert.equal(await deletedList.locator(".campaign-deleted-list li").count(), 1);
    assert.equal(await deletedList.getByRole("button", { name: "Restore", exact: true }).count(), 1);
    assert.equal(await deletedList.getByText(deletion.state.c.description, { exact: true }).count(), 0, "deleted entry does not show campaign details");
    console.log("PASS: deleted task leaves active list and remains as a compact name-only entry");
  } finally {
    await deletion.context.close();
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
