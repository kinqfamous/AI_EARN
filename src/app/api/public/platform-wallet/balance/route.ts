import {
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
    if (!context) throw new Error("Authorized staff session required");
    const value = await adminSessionRpc(context, "platform_wallet_balance", {});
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
