import test from "node:test";
import assert from "node:assert/strict";
import {
  hasFreshTreasuryMfa,
  platformWalletOperationSchema,
  platformWalletReceiptSchema,
  platformWalletSnapshotSchema,
  receiptMatchesOperation,
} from "../src/lib/platform-wallet/validation.ts";
const now = 1800000000,
  token = (claims) =>
    `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
const claims = {
  role: "authenticated",
  aal: "aal2",
  exp: now + 3600,
  amr: [{ method: "totp", timestamp: now - 60 }],
};
test("treasury requires recent timestamped TOTP and an unexpired verified AAL2 session", () => {
  assert.equal(hasFreshTreasuryMfa(token(claims), now), true);
  assert.equal(
    hasFreshTreasuryMfa(
      token({ ...claims, amr: [{ method: "mfa/totp", timestamp: now }] }),
      now,
    ),
    true,
  );
  for (const patch of [
    { role: "service_role" },
    { aal: "aal1" },
    { exp: now },
    { exp: "9999999999" },
    { amr: [] },
    { amr: ["totp"] },
    { amr: [{ method: "password", timestamp: now }] },
    { amr: [{ method: "totp", timestamp: now - 301 }] },
    { amr: [{ method: "totp", timestamp: now + 31 }] },
    { amr: [{ method: "totp", timestamp: String(now) }] },
  ])
    assert.equal(
      hasFreshTreasuryMfa(token({ ...claims, ...patch }), now),
      false,
      JSON.stringify(patch),
    );
  assert.equal(hasFreshTreasuryMfa("malformed", now), false);
});
test("treasury requests use exact whole bigint strings, stable UUIDs and no arbitrary destination", () => {
  const valid = {
    action: "transfer",
    amount: "9223372036854775807",
    reason: "Reviewed available treasury holdings",
    operationId: "11111111-1111-4111-8111-111111111111",
    expectedTreasuryUserId: "22222222-2222-4222-8222-222222222222",
    confirmed: true,
  };
  assert.equal(platformWalletOperationSchema.safeParse(valid).success, true);
  for (const amount of [
    "0",
    "-1",
    "1.1",
    "1e2",
    "5a",
    " 5",
    "9223372036854775808",
    5,
    Infinity,
    null,
  ])
    assert.equal(
      platformWalletOperationSchema.safeParse({ ...valid, amount }).success,
      false,
    );
  for (const patch of [
    { confirmed: false },
    { destinationUserId: "arbitrary" },
    { userId: "arbitrary" },
    { treasuryUserId: "arbitrary" },
    { action: "personal_burn" },
    { reason: "short" },
    { operationId: "bad" },
  ])
    assert.equal(
      platformWalletOperationSchema.safeParse({ ...valid, ...patch }).success,
      false,
    );
});

test("treasury receipts must match the operation, source and authenticated destination", () => {
  const operation = {
    action: "transfer",
    amount: "10",
    reason: "Reviewed treasury transfer",
    operationId: "33333333-3333-4333-8333-333333333333",
    expectedTreasuryUserId: "22222222-2222-4222-8222-222222222222",
    confirmed: true,
  };
  const receipt = {
    id: "44444444-4444-4444-8444-444444444444",
    operation_id: operation.operationId,
    treasury_user_id: operation.expectedTreasuryUserId,
    actor_user_id: "11111111-1111-4111-8111-111111111111",
    destination_user_id: "11111111-1111-4111-8111-111111111111",
    action: "transfer",
    amount: "10",
    reason: operation.reason,
    created_at: "2026-11-13T12:30:00.123456+01:00",
  };
  assert.equal(platformWalletReceiptSchema.safeParse(receipt).success, true);
  assert.equal(
    receiptMatchesOperation(receipt, operation, receipt.actor_user_id),
    true,
  );
  for (const patch of [
    { amount: "11" },
    { operation_id: receipt.id },
    { treasury_user_id: receipt.id },
    { reason: "A different reason" },
    { actor_user_id: receipt.id },
  ])
    assert.equal(
      receiptMatchesOperation(
        { ...receipt, ...patch },
        operation,
        receipt.actor_user_id,
      ),
      false,
    );
  assert.equal(
    platformWalletReceiptSchema.safeParse({
      ...receipt,
      destination_user_id: receipt.treasury_user_id,
    }).success,
    false,
  );
  assert.equal(
    platformWalletReceiptSchema.safeParse({ ...receipt, action: "burn" })
      .success,
    false,
  );
  assert.equal(platformWalletSnapshotSchema.safeParse({}).success, false);
  assert.equal(
    platformWalletOperationSchema.safeParse({
      ...operation,
      reason: "Reason with NUL\u0000",
    }).success,
    false,
  );
  assert.equal(
    platformWalletOperationSchema.safeParse({
      ...operation,
      operationId: "00000000-0000-0000-0000-000000000000",
    }).success,
    false,
  );
});
