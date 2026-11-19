import { randomUUID } from "node:crypto";
import {
  adminRpc,
  adminSessionRpc,
  getManagementContext,
  getVerifiedSession,
  isSuperAdmin,
  noStoreHeaders,
} from "@/lib/admin/auth";
import { isAllowedMutationOrigin } from "@/lib/security/request-origin";
import {
  hasFreshTreasuryMfa,
  treasuryVisibilitySchema,
  platformWalletOperationSchema,
  platformWalletReceiptSchema,
  receiptMatchesOperation,
} from "@/lib/platform-wallet/validation";
export const dynamic = "force-dynamic";
const headers = noStoreHeaders();
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Result = { ok: boolean; code?: string; [key: string]: unknown };
async function reject(
  actor: string | null,
  code: string,
  status: number,
  operationId: string | null = null,
) {
  try {
    await adminRpc("platform_wallet_rejection", {
      p_actor: actor,
      p_code: code,
      p_operation: operationId,
    });
  } catch {
    return Response.json(
      {
        code: "AUDIT_UNAVAILABLE",
        message:
          "The action was not started because its audit record could not be saved.",
      },
      { status: 503, headers },
    );
  }
  return Response.json({ code, operationId }, { status, headers });
}
export async function GET(request: Request) {
  const context = await getManagementContext(request).catch(() => null);
  if (!isSuperAdmin(context))
    return Response.json(
      { code: "PRIMARY_ADMIN_REQUIRED" },
      { status: 403, headers },
    );
  const url = new URL(request.url),
    page = Number(url.searchParams.get("page") ?? 0),
    operation = url.searchParams.get("operationId");
  if (
    !Number.isSafeInteger(page) ||
    page < 0 ||
    page > 10000 ||
    (operation && !uuid.test(operation))
  )
    return Response.json({ code: "INVALID_QUERY" }, { status: 400, headers });
  try {
    return Response.json(
      await adminSessionRpc(context, "platform_wallet_snapshot", {
        p_page: page,
        p_operation_id: operation,
      }),
      { headers },
    );
  } catch {
    return Response.json(
      {
        code: "PLATFORM_WALLET_UNAVAILABLE",
        message: "Platform Wallet could not be loaded. Refresh to retry.",
      },
      { status: 503, headers },
    );
  }
}
export async function POST(request: Request) {
  const session = await getVerifiedSession(request).catch(() => null);
  if (!session) return reject(null, "AUTH_REQUIRED", 401);
  if (!isAllowedMutationOrigin(request))
    return reject(session.userId, "ORIGIN_NOT_ALLOWED", 403);
  const context = await getManagementContext(request).catch(() => null);
  if (!isSuperAdmin(context))
    return reject(session.userId, "PRIMARY_ADMIN_REQUIRED", 403);
  let body: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 8000)
      return reject(context.userId, "INVALID_REQUEST", 413);
    body = JSON.parse(raw);
  } catch {
    return reject(context.userId, "INVALID_REQUEST", 400);
  }
  const setting = treasuryVisibilitySchema.safeParse(body);
  if (setting.success) {
    const v = setting.data;
    if (!context.aal2 || !hasFreshTreasuryMfa(context.bearer))
      return reject(context.userId, "FRESH_MFA_REQUIRED", 403, v.operationId);
    if (v.visibility === "public")
      return reject(context.userId, "PUBLIC_VISIBILITY_DISABLED", 409, v.operationId);
    try {
      const result = await adminSessionRpc<Result>(
        context,
        "platform_wallet_set_visibility",
        {
          p_visibility: v.visibility,
          p_operation_id: v.operationId,
          p_reason: v.reason,
          p_confirmed: v.confirmed,
        },
      );
      if (
        result?.ok !== true ||
        result.visibility !== v.visibility ||
        result.operationId !== v.operationId
      )
        throw new Error("Invalid visibility receipt");
      return Response.json(result, { headers });
    } catch {
      return Response.json(
        {
          code: "VISIBILITY_UNCONFIRMED",
          operationId: v.operationId,
          message:
            "Refresh visibility before retrying with the same operation identifier.",
        },
        { status: 503, headers },
      );
    }
  }
  const parsed = platformWalletOperationSchema.safeParse(body);
  if (!parsed.success) return reject(context.userId, "INVALID_REQUEST", 400);
  const v = parsed.data;
  if (!context.aal2)
    return reject(context.userId, "MFA_REQUIRED", 403, v.operationId);
  if (!hasFreshTreasuryMfa(context.bearer))
    return reject(context.userId, "FRESH_MFA_REQUIRED", 403, v.operationId);
  try {
    const result = await adminSessionRpc<Result>(
      context,
      "platform_wallet_command",
      {
        p_action: v.action,
        p_amount: v.amount,
        p_reason: v.reason,
        p_operation_id: v.operationId,
        p_expected_treasury: v.expectedTreasuryUserId,
        p_confirmed: v.confirmed,
      },
    );
    if (!result || typeof result.ok !== "boolean")
      throw Error("Invalid operation response");
    if (result.ok) {
      const receipt = platformWalletReceiptSchema.safeParse(result.transaction);
      if (
        !receipt.success ||
        !receiptMatchesOperation(receipt.data, v, context.userId)
      )
        throw Error("Invalid transaction receipt");
    }

    return Response.json(
      { ...result, operationId: v.operationId },
      {
        status: result.ok
          ? 200
          : [
                "AUTH_REQUIRED",
                "PRIMARY_ADMIN_REQUIRED",
                "MFA_REQUIRED",
                "FRESH_MFA_REQUIRED",
                "ACCOUNT_RESTRICTED",
              ].includes(result.code ?? "")
            ? 403
            : 409,
        headers,
      },
    );
  } catch {
    // A transport error cannot establish whether the transaction committed. The
    // immutable operation id supports recovery; never retry under a fresh id.
    return Response.json(
      {
        code: "OPERATION_UNCONFIRMED",
        operationId: v.operationId,
        requestId: randomUUID(),
        message:
          "The result was not confirmed. Check this operation before retrying with the same identifier.",
      },
      { status: 503, headers },
    );
  }
}
