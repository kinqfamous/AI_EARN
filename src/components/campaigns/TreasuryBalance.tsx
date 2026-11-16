"use client";
import { useCallback, useEffect, useState } from "react";
import { treasuryBalanceSchema } from "@/lib/platform-wallet/validation";
import { getAccessToken } from "@/lib/supabase/auth";
export function TreasuryBalance() {
  const [balance, setBalance] = useState<{
    available: string;
    reserved: string;
    total: string;
    asOf: string;
  } | null>(null);
  const [message, setMessage] = useState("Loading treasury balance…");
  const load = useCallback(async () => {
    setBalance(null);
    setMessage("Loading treasury balance…");
    try {
      const token = getAccessToken();
      const response = await fetch("/api/public/platform-wallet/balance", {
        cache: "no-store",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) throw new Error("Balance unavailable");
      setBalance(treasuryBalanceSchema.parse(await response.json()));
      setMessage("");
    } catch {
      setMessage("Treasury balance is unavailable for this visitor.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <section className="card" aria-label="Treasury balance">
      <h2>Treasury balance</h2>
      <p>
        Read-only aggregate across current and historical platform treasury
        accounts.
      </p>
      {balance && (
        <>
          <dl>
            <dt>Available diamonds</dt>
            <dd>{BigInt(balance.available).toLocaleString()}</dd>
            <dt>Reserved diamonds</dt>
            <dd>{BigInt(balance.reserved).toLocaleString()}</dd>
            <dt>Total holdings</dt>
            <dd>{BigInt(balance.total).toLocaleString()}</dd>
          </dl>
          <p>Reserved diamonds back existing obligations.</p>
          <p>Updated {new Date(balance.asOf).toLocaleString()}</p>
        </>
      )}
      <p role="status">{message}</p>
      <button className="btn" onClick={() => void load()}>
        Refresh balance
      </button>
    </section>
  );
}
