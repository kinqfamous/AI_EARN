import Link from "next/link";
import type { Metadata } from "next";
import { TreasuryBalance } from "@/components/campaigns/TreasuryBalance";
export const metadata: Metadata = {
  title: "AI EARN Treasury Balance",
  description: "View the public aggregate AI EARN treasury balance and diamond holdings.",
  alternates: { canonical: "https://aiearn.chat/treasury" },
  robots: { index: true, follow: true },
};
export default function TreasuryPage() {
  return (
    <main style={{ maxWidth: 840, margin: "40px auto", padding: 20 }}>
      <Link href="/">AI EARN</Link>
      <TreasuryBalance />
    </main>
  );
}
