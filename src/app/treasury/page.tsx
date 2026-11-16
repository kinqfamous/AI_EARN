import Link from "next/link";
import { TreasuryBalance } from "@/components/campaigns/TreasuryBalance";
export const metadata = { title: "AI EARN Treasury Balance" };
export default function TreasuryPage() {
  return (
    <main style={{ maxWidth: 840, margin: "40px auto", padding: 20 }}>
      <Link href="/">AI EARN</Link>
      <TreasuryBalance />
    </main>
  );
}
