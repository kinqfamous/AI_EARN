import { z } from "zod";
export const TREASURY_MFA_MAX_AGE_SECONDS = 300;
const maximum = 9223372036854775807n;
const uuid = z
  .string()
  .uuid()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
const unsignedAmount = z.string().regex(/^[0-9]+$/);
export const platformWalletOperationSchema = z
  .object({
    action: z.enum(["transfer", "burn"]),
    amount: z
      .string()
      .max(19)
      .regex(/^[1-9][0-9]*$/)
      .refine(
        (v) => /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= maximum,
        "Amount exceeds wallet capacity",
      ),
    reason: z
      .string()
      .trim()
      .min(8)
      .max(1000)
      .refine((v) => !v.includes("\u0000"), "Use a plain text reason"),
    operationId: uuid,
    expectedTreasuryUserId: uuid,
    confirmed: z.literal(true),
  })
  .strict();
/** Only call after the token has been verified by the existing session gate. */
export function hasFreshTreasuryMfa(
  verifiedBearer: string,
  nowSeconds = Date.now() / 1000,
): boolean {
  try {
    const claims = JSON.parse(
      Buffer.from(verifiedBearer.split(".")[1], "base64url").toString("utf8"),
    );
    return (
      claims.role === "authenticated" &&
      claims.aal === "aal2" &&
      Number.isInteger(claims.exp) &&
      claims.exp > nowSeconds &&
      Array.isArray(claims.amr) &&
      claims.amr.some((m: unknown) => {
        if (!m || typeof m !== "object") return false;
        const entry = m as { method?: unknown; timestamp?: unknown };
        return (
          ["totp", "mfa/totp"].includes(String(entry.method)) &&
          typeof entry.timestamp === "number" &&
          Number.isInteger(entry.timestamp) &&
          entry.timestamp >= nowSeconds - TREASURY_MFA_MAX_AGE_SECONDS &&
          entry.timestamp <= nowSeconds + 30
        );
      })
    );
  } catch {
    return false;
  }
}

export const platformWalletReceiptSchema = z
  .object({
    id: uuid,
    operation_id: uuid,
    treasury_user_id: uuid,
    actor_user_id: uuid,
    destination_user_id: uuid.nullable(),
    action: z.enum(["transfer", "burn"]),
    amount: z.string().regex(/^[1-9][0-9]*$/),
    reason: z.string().min(8).max(1000),
    created_at: z.string().datetime({ offset: true }),
  })
  .passthrough()
  .refine(
    (r) =>
      r.treasury_user_id !== r.actor_user_id &&
      (r.action === "transfer"
        ? r.destination_user_id === r.actor_user_id
        : r.destination_user_id === null),
    "Invalid treasury receipt",
  );
export function receiptMatchesOperation(
  receipt: z.infer<typeof platformWalletReceiptSchema>,
  operation: z.infer<typeof platformWalletOperationSchema>,
  personalUserId: string,
) {
  return (
    receipt.operation_id === operation.operationId &&
    receipt.action === operation.action &&
    receipt.amount === operation.amount &&
    receipt.reason === operation.reason &&
    receipt.treasury_user_id === operation.expectedTreasuryUserId &&
    receipt.actor_user_id === personalUserId
  );
}
export const platformWalletSnapshotSchema = z.object({
  balanceVisibility: z.enum(["private", "staff", "public"]).default("private"),
  configured: z.boolean(),
  treasuryUserId: uuid.nullable(),
  personalUserId: uuid,
  available: unsignedAmount,
  reserved: unsignedAmount,
  lifetimeFees: unsignedAmount,
  lifetimeFeeRefunds: unsignedAmount,
  lifetimeTransfers: unsignedAmount,
  lifetimeBurns: unsignedAmount,
  history: z.array(
    z.object({
      id: uuid,
      operation_id: uuid.nullable(),
      action: z.enum([
        "transfer",
        "burn",
        "community_fee",
        "exceptional_fee_refund",
      ]),
      amount: unsignedAmount,
      actor_user_id: uuid,
      created_at: z.string().datetime({ offset: true }),
      reason: z.string(),
      source_user_id: uuid.optional(),
      destination_user_id: uuid.nullable().optional(),
      campaign_id: uuid.nullable().optional(),
    }),
  ),
  audit: z.array(
    z.object({
      id: uuid,
      operation_id: uuid.nullable(),
      actor_user_id: uuid.nullable(),
      action: z.string().nullable(),
      amount: unsignedAmount.nullable(),
      outcome: z.enum(["success", "rejected"]),
      code: z.string(),
      transaction_id: uuid.nullable(),
      created_at: z.string().datetime({ offset: true }),
    }),
  ),
  hasMore: z.boolean(),
  receipt: platformWalletReceiptSchema.nullable(),
});

export const treasuryVisibilitySchema = z
  .object({
    action: z.literal("set_visibility"),
    visibility: z.enum(["private", "staff", "public"]),
    operationId: uuid,
    reason: z
      .string()
      .trim()
      .min(8)
      .max(1000)
      .refine((v) => !v.includes("\u0000")),
    confirmed: z.literal(true),
  })
  .strict();
export const treasuryBalanceSchema = z
  .object({
    available: unsignedAmount,
    reserved: unsignedAmount,
    total: unsignedAmount,
    asOf: z.string().datetime({ offset: true }),
  })
  .strict();
