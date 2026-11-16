import {
  adminRpc,
  adminSessionRpc,
  getManagementContext,
  noStoreHeaders,
} from "@/lib/admin/auth";
import { treasuryBalanceSchema } from "@/lib/platform-wallet/validation";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const headers = noStoreHeaders();
  try {
    const context = await getManagementContext(request).catch(() => null);
    const value = context
      ? await adminSessionRpc(context, "platform_wallet_balance", {})
      : await adminRpc("platform_wallet_public_balance", {});
    // Never forward an expanded privileged snapshot through the public route.
    const balance = treasuryBalanceSchema.parse(value);
    return Response.json(balance, { headers });
  } catch {
    return Response.json(
      { code: "BALANCE_UNAVAILABLE" },
      { status: 404, headers },
    );
  }
}
