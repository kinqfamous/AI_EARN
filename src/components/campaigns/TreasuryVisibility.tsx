"use client";
import { useRef, useState } from "react";
import {
  challengeMfaFactor,
  getAccessToken,
  listMfaFactors,
  verifyMfaFactor,
} from "@/lib/supabase/auth";
import { treasuryVisibilitySchema } from "@/lib/platform-wallet/validation";
type Visibility = "private" | "staff" | "public";
export function TreasuryVisibility({
  current,
  onSaved,
}: {
  current: Visibility;
  onSaved: () => Promise<unknown>;
}) {
  const [visibility, setVisibility] = useState<Visibility>(current);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef<ReturnType<
    typeof treasuryVisibilitySchema.parse
  > | null>(null);
  const inFlight = useRef(false);
  const save = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (!pending.current)
        pending.current = treasuryVisibilitySchema.parse({
          action: "set_visibility",
          visibility,
          reason,
          confirmed,
          operationId: crypto.randomUUID(),
        });
      const token = getAccessToken();
      if (!token) throw new Error("Sign in again.");
      const factor = (await listMfaFactors(token)).find(
        (f) => f.factor_type === "totp" && f.status === "verified",
      );
      if (!factor) throw new Error("Set up your admin authenticator first.");
      const challenge = await challengeMfaFactor(factor.id, token);
      await verifyMfaFactor(factor.id, challenge, code, token);
      const response = await fetch("/api/admin/platform-wallet", {
        method: "POST",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getAccessToken()}`,
        },
        body: JSON.stringify(pending.current),
      });
      const result = await response.json();
      if (
        !response.ok ||
        result.ok !== true ||
        result.operationId !== pending.current.operationId ||
        result.visibility !== pending.current.visibility
      )
        throw new Error(
          "Visibility was not confirmed. Refresh and retry this same request identifier: " +
            pending.current.operationId,
        );
      pending.current = null;
      setReason("");
      setConfirmed(false);
      setCode("");
      setMessage("Balance visibility saved.");
      await onSaved();
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Visibility was not confirmed.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
      setCode("");
    }
  };
  const locked = busy || pending.current !== null;
  return (
    <section
      className="treasury-visibility"
      aria-label="Treasury balance visibility"
    >
      <h4>Balance visibility</h4>
      <p>
        Current: {current}. Financial management always requires the primary
        administrator and fresh MFA.
      </p>
      <label>
        Who can view the balance?
        <select
          value={visibility}
          disabled={locked}
          onChange={(e) => setVisibility(e.target.value as Visibility)}
        >
          <option value="private">Private — primary admin only</option>
          <option value="staff">
            Staff — primary admin and authorized moderators
          </option>
          <option value="public">Public — anyone, including visitors</option>
        </select>
      </label>
      <p>
        Public shares aggregate holdings at{" "}
        <a href="/treasury" target="_blank" rel="noopener noreferrer">
          /treasury
        </a>
        . Previously published balances may have been copied.
      </p>
      <label>
        Reason
        <input
          value={reason}
          disabled={locked}
          maxLength={1000}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          disabled={locked}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        I confirm this balance visibility change
        {visibility === "public"
          ? " and publishing the aggregate balance to everyone"
          : ""}
        .
      </label>
      <label>
        Visibility authenticator code
        <input
          value={code}
          onChange={(e) =>
            setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
          }
          autoComplete="one-time-code"
          inputMode="numeric"
          maxLength={6}
          disabled={busy}
        />
      </label>
      <button
        className="btn"
        disabled={
          busy || !confirmed || reason.trim().length < 8 || code.length !== 6
        }
        onClick={() => void save()}
      >
        {busy
          ? "Saving…"
          : pending.current
            ? "Retry same visibility request"
            : "Save balance visibility"}
      </button>
      {pending.current && (
        <p>
          Pending operation: {pending.current.operationId}. Its selection is
          locked until confirmed.
        </p>
      )}
      <p role="status">{message}</p>
    </section>
  );
}
