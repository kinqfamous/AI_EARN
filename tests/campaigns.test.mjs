import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  quoteDiamonds,
  proofSchema,
  communitySchema,
  definitionSchema,
  pricingSchema,
} from "../src/lib/campaigns/validation.ts";
test("whole diamond pricing handles exact participant quantities and ceiling allocation", () => {
  for (const [n, r, b, t, f] of [
    [10, 5, 50, 72, 22],
    [10, 10, 100, 143, 43],
    [20, 10, 200, 286, 86],
    [1, 5, 5, 8, 3],
  ])
    assert.deepEqual(quoteDiamonds(BigInt(n), BigInt(r), 3000n), {
      budget: BigInt(b),
      total: BigInt(t),
      fee: BigInt(f),
    });
  for (let n = 1n; n < 100n; n++)
    for (const rate of [0n, 1n, 2000n, 3000n, 9999n]) {
      const q = quoteDiamonds(n, 5n, rate);
      assert.equal(q.budget, n * 5n);
      assert.equal(q.total - q.budget, q.fee);
      assert.ok(q.total * (10000n - rate) >= q.budget * 10000n);
      assert.ok((q.total - 1n) * (10000n - rate) < q.budget * 10000n);
    }
  assert.throws(() => quoteDiamonds(1n, 5n, 10000n));
  assert.throws(() => quoteDiamonds(0n, 5n, 3000n));
});
test("engagement categories can be saved without a policy reference while the migration drops only that database gate", () => {
  assert.ok(pricingSchema.safeParse({
    enabled: true,
    fee_bps: 3000,
    minimum_reward: 5,
    moderator_reviews: true,
    packages: [{ id: "basic", name: "Basic", reward: 5, requirements: "Original disclosed task", enabled: true }],
    allowed_types: ["follow"],
    policy_authorization: null,
    min_participants: 1,
    max_participants: 1000,
    durations: [24],
    max_funding: 1000000,
    platform_user_id: null,
  }).success);
  const migration = readFileSync(new URL("../supabase/migrations/202611160002_remove_policy_authorization_category_gate.sql", import.meta.url), "utf8");
  assert.match(migration, /policy_authorization/);
  assert.match(migration, /allowed_types/);
  assert.match(migration, /drop constraint/);
  assert.doesNotMatch(migration, /drop column|drop table|delete from/i);
});
test("proof accepts lightweight evidence and rejects spoofed URLs, scripts, uploads and fake verification", () => {
  assert.ok(
    proofSchema.safeParse({
      x_post_url: "https://x.com/member/status/123",
      x_username: "member",
      response: "Original disclosed content",
    }).success,
  );
  const sharedPost = proofSchema.parse({
    x_post_url: "https://www.twitter.com/member/status/123/?s=20&t=share",
    x_username: "@member",
  });
  assert.equal(sharedPost.x_post_url, "https://x.com/member/status/123");
  assert.equal(sharedPost.x_username, "member");
  for (const proof of [
    { x_post_url: "https://x.com.evil.test/member/status/123" },
    { public_url: "javascript:alert(1)" },
    { public_url: "http://example.com" },
    { public_url: "https://user:secret@example.com" },
    { screenshot: "file.png" },
    { verified: true },
    { x_username: "invalid username" },
    { confirmation: true },
    { response: "a".repeat(2001) },
  ])
    assert.equal(proofSchema.safeParse(proof).success, false);
});
test("campaign validation rejects manipulated financial values and preserves requirement maxima", () => {
  const v = {
    title: "Official feedback",
    description: "Provide original useful feedback",
    audience: "everyone",
    max_per_user: 10,
    requirements: [
      {
        title: "Community feedback",
        type: "custom_manual",
        reward: 10,
        config: { proof_fields: ["public_url"] },
      },
    ],
  };
  assert.ok(definitionSchema.safeParse(v).success);
  assert.equal(definitionSchema.safeParse({ ...v, requirements: [{ ...v.requirements[0], config: { proof_fields: [] } }] }).success, false, "manual requirements must configure evidence inputs");
  assert.equal(
    definitionSchema.safeParse({ ...v, max_per_user: 9 }).success,
    false,
  );
  assert.equal(
    definitionSchema.safeParse({
      ...v,
      requirements: [
        {
          ...v.requirements[0],
          type: "javascript",
          config: { code: "return true" },
        },
      ],
    }).success,
    false,
  );
  const c = {
    title: "Community research",
    description: "Give useful public feedback",
    instructions: "Original disclosed public post",
    destination_url: "https://x.com/AiearnChat",
    category: "community_feedback",
    package_id: "basic",
    quantity: 10,
    duration_hours: 24,
  };
  assert.ok(communitySchema.safeParse(c).success);
  for (const patch of [
    { quantity: 1.5 },
    { quantity: -1 },
    { total: 1 },
    { reward: 1 },
    { fee_bps: 0 },
    { category: "arbitrary_script" },
    { duration_hours: 0 },
  ])
    assert.equal(communitySchema.safeParse({ ...c, ...patch }).success, false);
});
