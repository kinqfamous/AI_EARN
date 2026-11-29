import { z } from "zod";
const plainText = /^(?![\s\S]*<\/?[A-Za-z][^>]*>)[\s\S]*$/;
const whole = z.number().int().positive().max(1_000_000_000);
const https = z
  .string()
  .max(2000)
  .url()
  .refine((value) => {
    try {
      const u = new URL(value);
      return (
        u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        !/[<>\s]/.test(value)
      );
    } catch {
      return false;
    }
  }, "Enter a public HTTPS URL");
export const proofSchema = z
  .object({
    public_url: https.optional(),
    x_post_url: z
      .string()
      .max(2000)
      .transform((value, ctx) => {
        try {
          const url = new URL(value.trim());
          const host = url.hostname.toLowerCase().replace(/^www\./, "");
          const match = url.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/([1-9][0-9]{0,29})\/?$/);
          if (url.protocol !== "https:" || url.username || url.password || url.port || !["x.com", "twitter.com", "mobile.x.com"].includes(host) || !match) {
            ctx.addIssue({ code: "custom", message: "Enter a public X post URL." });
            return z.NEVER;
          }
          // Strip share tracking parameters and normalize legacy Twitter links so
          // the value matches the canonical form validated by the database.
          return `https://x.com/${match[1]}/status/${match[2]}`;
        } catch {
          ctx.addIssue({ code: "custom", message: "Enter a public X post URL." });
          return z.NEVER;
        }
      })
      .optional(),
    x_username: z
      .string()
      .max(16)
      .transform((value) => value.trim().replace(/^@/, ""))
      .pipe(z.string().regex(/^[A-Za-z0-9_]{1,15}$/))
      .optional(),
    response: z.string().trim().min(1).max(2000).optional(),
    confirmation: z.literal("true").optional(),
  })
  .strict();
const config = z
  .object({
    proof_fields: z
      .array(
        z.enum([
          "public_url",
          "x_post_url",
          "x_username",
          "response",
          "confirmation",
        ]),
      )
      .max(5)
      .optional(),
    plan_rewards: z
      .record(z.enum(["starter", "basic", "pro", "business", "elite"]), whole)
      .optional(),
    target: z.number().int().min(1).max(1000).optional(),
    instructions: z.string().max(8000).optional(),
    disclosure: z.boolean().optional(),
  })
  .strict();
export const requirementSchema = z.object({
  title: z.string().trim().min(3).max(160),
  type: z.enum([
    "subscription_purchase",
    "referral_milestone",
    "social_submission",
    "custom_manual",
    "internal_chat",
  ]),
  reward: whole,
  config,
});
export const definitionSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(3)
      .max(120)
      .regex(plainText, "Use plain text without HTML"),
    description: z
      .string()
      .trim()
      .min(3)
      .max(4000)
      .regex(plainText, "Use plain text without HTML"),
    instructions: z
      .string()
      .max(8000)
      .regex(plainText, "Use plain text without HTML")
      .default(""),
    category: z.string().max(80).optional(),
    destination_url: z.union([https, z.literal("")]).optional(),
    audience: z.enum(["everyone", "subscribers"]),
    max_per_user: whole,
    budget: whole.nullable().optional(),
    max_participants: z.number().int().min(1).max(100000).nullable().optional(),
    hidden: z.boolean().optional(),
    ends_at: z.string().datetime({ offset: true }).nullable().optional(),
    requirements: z.array(requirementSchema).min(1).max(20),
  })
  .strict()
  .superRefine((v, ctx) => {
    v.requirements.forEach((requirement, index) => {
      if (["social_submission", "custom_manual"].includes(requirement.type) && !requirement.config.proof_fields?.length) {
        ctx.addIssue({
          code: "custom",
          path: ["requirements", index, "config", "proof_fields"],
          message: "Choose at least one proof field so users can submit this requirement.",
        });
      }
    });
    if (v.requirements.reduce((n, r) => n + r.reward, 0) !== v.max_per_user)
      ctx.addIssue({
        code: "custom",
        message: "Total reward must equal requirement maxima",
      });
  });
export const communitySchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(3)
      .max(120)
      .regex(plainText, "Use plain text without HTML"),
    description: z
      .string()
      .trim()
      .min(3)
      .max(4000)
      .regex(plainText, "Use plain text without HTML"),
    instructions: z
      .string()
      .trim()
      .min(3)
      .max(8000)
      .regex(plainText, "Use plain text without HTML"),
    destination_url: https,
    category: z.enum([
      "sponsored_post",
      "independent_review",
      "community_feedback",
      "follow",
      "like",
      "repost",
      "comment",
      "quote",
    ]),
    package_id: z.string().regex(/^[a-z0-9_]{1,40}$/),
    quantity: z.number().int().min(1).max(100000),
    duration_hours: z.number().int().min(1).max(8760),
  })
  .strict();
export const pricingSchema = z
  .object({
    enabled: z.boolean(),
    fee_bps: z.number().int().min(0).max(9999),
    minimum_reward: whole.max(1000000).optional(),
    moderator_reviews: z.boolean().optional(),
    packages: z
      .array(
        z.object({
          id: z.string().regex(/^[a-z0-9_]{1,40}$/),
          name: z.string().min(1).max(100),
          reward: whole,
          requirements: z.string().min(3).max(1000),
          enabled: z.boolean(),
          proof_fields: z
            .array(
              z.enum([
                "public_url",
                "x_post_url",
                "x_username",
                "response",
                "confirmation",
              ]),
            )
            .min(1)
            .max(5)
            .optional(),
        }),
      )
      .min(1)
      .max(20),
    allowed_types: z
      .array(
        z.enum([
          "sponsored_post",
          "independent_review",
          "community_feedback",
          "follow",
          "like",
          "repost",
          "comment",
          "quote",
        ]),
      )
      .max(8),
    policy_authorization: z.string().max(2000).nullable().optional(),
    min_participants: whole,
    max_participants: whole,
    durations: z.array(z.number().int().min(1).max(8760)).min(1).max(20),
    max_funding: whole,
    platform_user_id: z.string().uuid().nullable(),
  })
  .strict();
export const commandSchema = z
  .object({
    action: z.string().min(1).max(40),
    id: z.string().uuid().nullable().optional(),
    values: z.record(z.string(),z.unknown()).default({}),
  })
  .strict();
/** Preview helper only. PostgreSQL independently calculates and locks financial quotes. */
export function quoteDiamonds(
  quantity: bigint,
  reward: bigint,
  feeBps: bigint,
) {
  if (quantity <= 0n || reward <= 0n || feeBps < 0n || feeBps >= 10000n)
    throw new RangeError("Invalid pricing");
  const budget = quantity * reward,
    denominator = 10000n - feeBps,
    total = (budget * 10000n + denominator - 1n) / denominator;
  return { budget, total, fee: total - budget };
}
