"use client";
import { TreasuryVisibility } from "./TreasuryVisibility";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  platformWalletOperationSchema,
  platformWalletReceiptSchema,
  platformWalletSnapshotSchema,
  receiptMatchesOperation,
} from "@/lib/platform-wallet/validation";
import {
  challengeMfaFactor,
  getAccessToken,
  listMfaFactors,
  verifyMfaFactor,
} from "@/lib/supabase/auth";
type Transaction = {
  id: string;
  operation_id: string | null;
  action: string;
  amount: string;
  actor_user_id: string;
  created_at: string;
  reason: string;
  source_user_id?: string;
  destination_user_id?: string | null;
  campaign_id?: string | null;
};
type Attempt = {
  id: string;
  operation_id: string | null;
  actor_user_id: string | null;
  action: string | null;
  amount: string | null;
  outcome: string;
  code: string;
  transaction_id: string | null;
  created_at: string;
};
type Snapshot = {
  balanceVisibility: "private" | "staff" | "public";
  configured: boolean;
  treasuryUserId: string | null;
  personalUserId: string;
  available: string;
  reserved: string;
  lifetimeFees: string;
  lifetimeFeeRefunds: string;
  lifetimeTransfers: string;
  lifetimeBurns: string;
  history: Transaction[];
  audit: Attempt[];
  hasMore: boolean;
  receipt: Transaction | null;
};
type Pending = {
  action: "transfer" | "burn";
  amount: string;
  reason: string;
  operationId: string;
  expectedTreasuryUserId: string;
  confirmed: true;
};
class WalletError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
const messages: Record<string, string> = {
  AUTH_REQUIRED: "Sign in again.",
  PRIMARY_ADMIN_REQUIRED:
    "Platform Wallet is restricted to the verified primary administrator.",
  MFA_REQUIRED: "Verify your authenticator to continue.",
  FRESH_MFA_REQUIRED:
    "Your MFA verification is no longer recent. Enter a fresh authenticator code.",
  INSUFFICIENT_TREASURY_FUNDS:
    "The treasury does not have enough available diamonds.",
  TREASURY_CHANGED:
    "The configured treasury changed. Refresh and review a new confirmation.",
  TREASURY_NOT_CONFIGURED:
    "Configure a separate platform wallet in Community pricing first.",
  SEPARATE_TREASURY_REQUIRED:
    "Use a separate platform account. Personal-wallet burning is not available.",
  IDEMPOTENCY_CONFLICT:
    "This operation identifier already belongs to different details. Check its recorded transaction.",
  OPERATION_FAILED:
    "The transaction was rolled back. Check its audit record before retrying.",
  INVALID_REQUEST: "Review the amount, reason and confirmation.",
  INVALID_AMOUNT: "Enter a positive whole-diamond amount.",
};
async function api(path: string, body?: object) {
  const token = getAccessToken();
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false)
    throw new WalletError(
      data.code ?? "UNAVAILABLE",
      messages[data.code] ?? data.message ?? "Platform Wallet is unavailable.",
    );
  return data;
}
async function snapshotApi(path: string): Promise<Snapshot> {
  const result = platformWalletSnapshotSchema.safeParse(await api(path));
  if (!result.success)
    throw new WalletError(
      "INVALID_SNAPSHOT",
      "Platform Wallet returned an invalid snapshot. No action was started.",
    );
  return result.data;
}
const fmt = (v: string) =>
  /^[0-9]+$/.test(v) ? BigInt(v).toLocaleString() : "—";
export function PlatformWalletPanel() {
  const [data, setData] = useState<Snapshot | null>(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [page, setPage] = useState(0),
    [action, setAction] = useState<"transfer" | "burn">("transfer"),
    [amount, setAmount] = useState(""),
    [reason, setReason] = useState(""),
    [pending, setPending] = useState<Pending | null>(null),
    [confirmed, setConfirmed] = useState(false),
    [code, setCode] = useState(""),
    [uncertain, setUncertain] = useState(false);
  const inFlight = useRef(false);
  const confirmationRef = useRef<HTMLElement | null>(null);
  const load = useCallback(async () => {
    const snapshot = await snapshotApi(
      `/api/admin/platform-wallet?page=${page}`,
    );
    setData(snapshot);
    return snapshot;
  }, [page]);
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, [load]);
  useEffect(() => {
    if (pending) confirmationRef.current?.focus();
  }, [pending]);
  const storageKey = data?.personalUserId
    ? `aiearn-platform-wallet-pending:${data.personalUserId}`
    : null;
  useEffect(() => {
    if (!data?.personalUserId) return;
    try {
      const raw = window.sessionStorage.getItem(
        `aiearn-platform-wallet-pending:${data.personalUserId}`,
      );
      if (!raw) return;
      const restored = platformWalletOperationSchema.safeParse(JSON.parse(raw));
      if (restored.success) {
        setPending(restored.data);
        setUncertain(true);
        setConfirmed(false);
        setCode("");
      }
    } catch {
      setError(
        "The saved operation could not be read. Check treasury history before starting another action.",
      );
    }
  }, [data?.personalUserId]);
  const forgetPending = () => {
    if (storageKey) {
      try {
        window.sessionStorage.removeItem(storageKey);
      } catch {
        /* A retained id can still be reconciled safely. */
      }
    }
  };
  const review = () => {
    setError("");
    setMessage("");
    if (!data?.treasuryUserId) return;
    if (
      !/^[1-9][0-9]{0,18}$/.test(amount) ||
      BigInt(amount) > 9223372036854775807n
    ) {
      setError("Enter a positive whole-diamond amount.");
      return;
    }
    if (BigInt(amount) > BigInt(data.available)) {
      setError(messages.INSUFFICIENT_TREASURY_FUNDS);
      return;
    }
    const operation: Pending = {
      action,
      amount,
      reason: reason.trim(),
      operationId: crypto.randomUUID(),
      expectedTreasuryUserId: data.treasuryUserId,
      confirmed: true,
    };
    try {
      if (!storageKey) throw Error();
      window.sessionStorage.setItem(storageKey, JSON.stringify(operation));
    } catch {
      setError(
        "The operation identifier could not be saved. Enable session storage before starting this action.",
      );
      return;
    }
    setPending(operation);
    setConfirmed(false);
    setCode("");
    setUncertain(false);
  };
  const completed = async (receipt: Transaction) => {
    forgetPending();
    setPending(null);
    setCode("");
    setConfirmed(false);
    setUncertain(false);
    setAmount("");
    setReason("");
    setMessage(
      `${receipt.action === "burn" ? "Burned" : "Transferred"} ${fmt(receipt.amount)} diamonds. Transaction ${receipt.id}.`,
    );
    window.dispatchEvent(new Event("diamond-wallet-changed"));
    try {
      await load();
    } catch {
      setError(
        "The transaction is confirmed, but balances could not refresh. Refresh Platform Wallet before another action.",
      );
      setData(null);
    }
  };
  const recover = async (operation: Pending) => {
    const snapshot = await snapshotApi(
      `/api/admin/platform-wallet?operationId=${operation.operationId}&page=${page}`,
    );
    setData(snapshot);
    if (snapshot.receipt) {
      const receipt = platformWalletReceiptSchema.safeParse(snapshot.receipt);
      if (
        !receipt.success ||
        !receiptMatchesOperation(
          receipt.data,
          operation,
          snapshot.personalUserId,
        )
      )
        throw new Error(
          "The recorded operation differs. Review its transaction history.",
        );
      await completed(snapshot.receipt);
      return true;
    }
    return false;
  };
  const checkStatus = async () => {
    if (!pending || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      if (!(await recover(pending))) {
        setUncertain(false);
        setMessage(
          "No completed transaction is recorded for this identifier. You may verify MFA and retry this same operation.",
        );
      }
    } catch {
      setUncertain(true);
      setError(
        "Operation status could not be confirmed. Keep this identifier and refresh before retrying.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const submit = async () => {
    if (!pending || !confirmed || uncertain || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    let sent = false;
    try {
      const token = getAccessToken();
      if (!token) throw new Error("Sign in again.");
      const factor = (await listMfaFactors(token)).find(
        (f) => f.factor_type === "totp" && f.status === "verified",
      );
      if (!factor)
        throw new Error(
          "Set up your admin authenticator in Manual rewards first.",
        );
      const challenge = await challengeMfaFactor(factor.id, token);
      await verifyMfaFactor(factor.id, challenge, code, token);
      sent = true;
      const result = await api("/api/admin/platform-wallet", pending);
      const receipt = platformWalletReceiptSchema.safeParse(result.transaction);
      if (
        !receipt.success ||
        !data ||
        !receiptMatchesOperation(receipt.data, pending, data.personalUserId)
      )
        throw new Error(
          "The receipt was not confirmed. Check operation status.",
        );
      await completed(receipt.data);
    } catch (e) {
      if (sent) {
        setUncertain(true);
        try {
          if (await recover(pending)) return;
        } catch {
          /* Keep the operation identifier for recovery. */
        }
      }
      setError(
        e instanceof Error
          ? e.message
          : "The action was not confirmed. Check its status before retrying.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <section
      className="card platform-wallet-panel"
      aria-labelledby="platform-wallet-heading"
    >
      <h3 id="platform-wallet-heading">Platform Wallet</h3>
      {data && <TreasuryVisibility current={data.balanceVisibility} onSaved={load}/>}
      <p className="help">
        Manage available Community Task fee diamonds. Reserved funds remain
        protected.
      </p>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      <button
        type="button"
        className="btn"
        disabled={busy}
        onClick={() =>
          void load()
            .then(() => setError(""))
            .catch((e) => setError(e.message))
        }
      >
        Refresh Platform Wallet
      </button>
      {!data ? (
        <p className="help">
          Treasury details require a verified primary administrator session.
        </p>
      ) : (
        <>
          <dl className="campaign-summary">
            <dt>Available treasury diamonds</dt>
            <dd>{fmt(data.available)} ◆</dd>
            <dt>Reserved treasury diamonds</dt>
            <dd>{fmt(data.reserved)} ◆</dd>
            <dt>Lifetime Community Task fees received</dt>
            <dd>{fmt(data.lifetimeFees)} ◆</dd>
            <dt>Lifetime exceptional fee refunds</dt>
            <dd>{fmt(data.lifetimeFeeRefunds)} ◆</dd>
            <dt>Lifetime treasury transfers</dt>
            <dd>{fmt(data.lifetimeTransfers)} ◆</dd>
            <dt>Lifetime treasury burns</dt>
            <dd>{fmt(data.lifetimeBurns)} ◆</dd>
          </dl>
          <p className="help">
            Available/reserved balances refer to the current treasury. Lifetime
            totals and history include earlier configured platform accounts.
          </p>
          {!data.configured ? (
            <p>
              Configure a separate platform account in Community pricing before
              using treasury actions.
            </p>
          ) : data.treasuryUserId === data.personalUserId ? (
            <p className="notice">{messages.SEPARATE_TREASURY_REQUIRED}</p>
          ) : !pending ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                review();
              }}
            >
              <div className="campaign-form-grid">
                <label className="field">
                  Platform Wallet action
                  <select
                    className="input"
                    value={action}
                    onChange={(e) =>
                      setAction(e.target.value as "transfer" | "burn")
                    }
                  >
                    <option value="transfer">Transfer Diamonds</option>
                    <option value="burn">Burn Diamonds</option>
                  </select>
                </label>
                <label className="field">
                  Whole diamonds
                  <input
                    className="input"
                    inputMode="numeric"
                    pattern="[1-9][0-9]*"
                    required
                    maxLength={19}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    autoComplete="off"
                  />
                </label>
              </div>
              <label className="field">
                Treasury action reason
                <textarea
                  className="input"
                  required
                  minLength={8}
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <p className="help">
                Transfers go directly to your authenticated personal AI EARN
                wallet. Each action requires a fresh authenticator verification.
              </p>
              <button className="btn btn-primary" disabled={busy}>
                {action === "transfer"
                  ? "Review Transfer Diamonds"
                  : "Review Burn Diamonds"}
              </button>
            </form>
          ) : null}
          {pending && (
            <section
              className="campaign-rule"
              role="region"
              aria-label="Confirm Platform Wallet action"
              tabIndex={-1}
              ref={confirmationRef}
            >
              <h4>
                {pending.action === "burn"
                  ? "Confirm irreversible burn"
                  : "Confirm treasury transfer"}
              </h4>
              <p>
                {fmt(pending.amount)} diamonds{" "}
                {pending.action === "burn"
                  ? "will be permanently removed from available treasury funds. This cannot be undone."
                  : "will move from the treasury into your personal AI EARN wallet."}
              </p>
              <p className="help">
                Treasury: {pending.expectedTreasuryUserId}
                {pending.action === "transfer"
                  ? ` · Your personal account: ${data.personalUserId}`
                  : ""}
              </p>
              <p>{pending.reason}</p>
              <p className="help">
                Operation identifier: {pending.operationId}
              </p>
              <label className="campaign-check">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={busy}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                {pending.action === "burn"
                  ? "I understand this burn permanently destroys the stated treasury diamonds."
                  : "I confirm the amount and transfer to my personal wallet."}
              </label>
              <label className="field">
                Fresh authenticator code
                <input
                  className="input"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={8}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                />
              </label>
              {uncertain && (
                <p className="help">
                  Check the operation status before sending another financial
                  request. Retry using this same identifier if no completed
                  transaction is recorded.
                </p>
              )}
              <div className="admin-actions">
                <button
                  className="btn"
                  disabled={busy || uncertain}
                  onClick={() => {
                    forgetPending();
                    setPending(null);
                    setCode("");
                  }}
                >
                  Cancel
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void checkStatus()}
                >
                  Check operation status
                </button>
                <button
                  className="btn btn-primary"
                  disabled={
                    busy || uncertain || !confirmed || !/^\d{6,8}$/.test(code)
                  }
                  onClick={() => void submit()}
                >
                  {busy
                    ? "Confirming…"
                    : pending.action === "burn"
                      ? "Verify MFA and Permanently Burn"
                      : "Verify MFA and Transfer"}
                </button>
              </div>
            </section>
          )}
          <h4>Recent treasury transactions</h4>
          {data.history.length === 0 ? (
            <p className="help">No treasury transactions recorded.</p>
          ) : (
            data.history.map((t) => (
              <article className="campaign-rule" key={t.id}>
                <strong>
                  {t.action.replaceAll("_", " ")} · {fmt(t.amount)} ◆
                </strong>
                <p>{t.reason}</p>
                <p className="help">
                  {new Date(t.created_at).toLocaleString()} · Operator{" "}
                  {t.actor_user_id} · Transaction {t.id}
                  {t.operation_id ? ` · Operation ${t.operation_id}` : ""}
                  {t.campaign_id ? ` · Campaign ${t.campaign_id}` : ""}
                </p>
              </article>
            ))
          )}
          <h4>Platform Wallet audit</h4>
          {data.audit.map((a) => (
            <p className="help" key={a.id}>
              {new Date(a.created_at).toLocaleString()} · {a.outcome} ·{" "}
              {a.action ?? "request"} ·{" "}
              {a.amount ? `${fmt(a.amount)} ◆ · ` : ""}
              {a.code} · {a.actor_user_id ?? "Unauthenticated request"} ·{" "}
              {a.operation_id ?? a.id}
            </p>
          ))}
          <div className="admin-actions">
            <button
              className="btn"
              disabled={busy || !page}
              onClick={() => setPage(page - 1)}
            >
              Previous treasury records
            </button>
            <span>Page {page + 1}</span>
            <button
              className="btn"
              disabled={busy || !data.hasMore}
              onClick={() => setPage(page + 1)}
            >
              Next treasury records
            </button>
          </div>
        </>
      )}
    </section>
  );
}
