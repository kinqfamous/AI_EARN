"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  challengeMfaFactor,
  getAccessToken,
  listMfaFactors,
  verifyMfaFactor,
} from "@/lib/supabase/auth";
import { TreasuryBalance } from "./TreasuryBalance";
import { PlatformWalletPanel } from "./PlatformWalletPanel";
import { CampaignBuilder } from "./CampaignBuilder";
import {
  campaignApi,
  campaignName,
  deadline,
  label,
  type Campaign,
  type Pricing,
  type Snapshot,
  type Submission,
} from "./client";
export function CampaignAdminPanel({
  community = false,
  moderator = false,
}: {
  community?: boolean;
  moderator?: boolean;
}) {
  const [data, setData] = useState<Snapshot | null>(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [page, setPage] = useState(0),
    [filter, setFilter] = useState("all"),
    [kind, setKind] = useState(community ? "community" : "official"),
    [builder, setBuilder] = useState<"task" | "quest" | null>(null),
    [editing, setEditing] = useState<Campaign | undefined>(),
    [pending, setPending] = useState<object | null>(null),
    [code, setCode] = useState(""),
    [selected, setSelected] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<{
      action: string;
      id: string;
    } | null>(null),
    [refundAmount, setRefundAmount] = useState(""),
    [refundReason, setRefundReason] = useState("");
  const [statusCheck, setStatusCheck] = useState<
    | { action: "pricing"; values: Record<string, unknown>; acknowledged: boolean; failure: string }
    | { action: "approve_campaign"; id: string; acknowledged: boolean; failure: string }
    | null
  >(null);
  const operationId = useRef<string | null>(null);
  const listedCampaigns = data?.campaigns ?? [];
  const serverTime = data?.serverTime ?? new Date().toISOString();
  const activeCampaigns = listedCampaigns.filter((campaign) => !campaign.deleted_at);
  const deletedCampaigns = listedCampaigns.filter((campaign) => Boolean(campaign.deleted_at));
  const load = useCallback(async () => {
    const q = new URLSearchParams({
      page: String(page),
      kind,
      filter,
      ...(selected ? { id: selected } : {}),
    });
    const snapshot = await campaignApi(`/api/admin/campaigns?${q}`) as Snapshot;
    setData(snapshot);
    return snapshot;
  }, [page, kind, filter, selected]);
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, [load]);
  const refreshFinancialStatus = async (
    check: NonNullable<typeof statusCheck>,
  ): Promise<boolean> => {
    setError("");
    try {
      const snapshot = await load();
      if (check.action === "pricing") {
        const saved = snapshot.pricing;
        const requestedTreasury = typeof check.values.platform_user_id === "string" ? check.values.platform_user_id : null;
        const matches = Boolean(saved) && saved.enabled === check.values.enabled &&
          saved.platform_user_id === requestedTreasury &&
          saved.fee_bps === check.values.fee_bps &&
          saved.minimum_reward === (check.values.minimum_reward ?? 5) &&
          saved.moderator_reviews === (check.values.moderator_reviews ?? true) &&
          saved.min_participants === check.values.min_participants &&
          saved.max_participants === check.values.max_participants &&
          saved.max_funding === check.values.max_funding &&
          JSON.stringify(saved.durations) === JSON.stringify(check.values.durations) &&
          JSON.stringify(saved.allowed_types) === JSON.stringify(check.values.allowed_types) &&
          JSON.stringify(saved.packages) === JSON.stringify(check.values.packages);
        if (matches) {
          setMessage(`Status refresh confirms the requested pricing settings are saved${saved?.enabled ? " and community funding is enabled" : "; community funding remains disabled"}.`);
          setStatusCheck(null);
          return true;
        }
        if (!check.acknowledged && saved) {
          setError(`${check.failure || "The pricing change did not save."} Status refresh confirms the requested settings were not saved; the previous pricing version remains active. Correct the issue before retrying.`);
          setStatusCheck(null);
          return false;
        }
      } else {
        const campaign = snapshot.campaigns.find((item) => item.id === check.id);
        if (campaign?.status === "open" && campaign.funding?.activated_at) {
          setMessage("Status refresh confirms the campaign is active.");
          setConfirmation(null);
          setStatusCheck(null);
          return true;
        }
        if (!check.acknowledged && campaign?.status === "pending_review" && !campaign.funding?.activated_at) {
          setError(`${check.failure || "Activation did not complete."} Status refresh confirms the campaign is still pending review. Resolve the reported issue before retrying; activation uses a stable fee operation key and is safe to retry after status is confirmed.`);
          setStatusCheck(null);
          return false;
        }
      }
      setError("The latest status does not confirm this operation. Refresh status again before retrying.");
      setStatusCheck(check);
      return false;
    } catch {
      setError("The operation outcome is unknown because status could not be refreshed. Do not retry until status can be confirmed.");
      setStatusCheck(check);
      return false;
    }
  };
  const perform = async (body: object) => {
    setBusy(true);
    setError("");
    setMessage("");
    let acknowledged = false;
    try {
      await campaignApi("/api/admin/campaigns", body);
      acknowledged = true;
      const command = body as { action?: unknown; id?: unknown; values?: unknown };
      const values = command.values && typeof command.values === "object" ? command.values as Record<string, unknown> : {};
      if (command.action === "pricing") {
        await refreshFinancialStatus({ action: "pricing", values, acknowledged: true, failure: "" });
      } else if (command.action === "approve_campaign" && typeof command.id === "string") {
        await refreshFinancialStatus({ action: "approve_campaign", id: command.id, acknowledged: true, failure: "" });
      } else {
        setMessage(command.action === "delete"
          ? "Task or quest removed from public discovery. It remains in the Deleted filter so its history can be restored or reviewed."
          : "Changes saved.");
        await load();
      }
      setConfirmation(null);
      setBuilder(null);
      setEditing(undefined);
      setPending(null);
      operationId.current = null;
    } catch (e) {
      if (e instanceof Error && e.message === "MFA_REQUIRED") setPending(body);
      else {
        const command = body as { action?: unknown; id?: unknown; values?: unknown };
        const values = command.values && typeof command.values === "object" ? command.values as Record<string, unknown> : {};
        if (command.action === "pricing") {
          setStatusCheck({ action: "pricing", values, acknowledged, failure: e instanceof Error ? e.message : "Pricing update failed." });
          await refreshFinancialStatus({ action: "pricing", values, acknowledged, failure: e instanceof Error ? e.message : "Pricing update failed." });
        } else if (command.action === "approve_campaign" && typeof command.id === "string") {
          setStatusCheck({ action: "approve_campaign", id: command.id, acknowledged, failure: e instanceof Error ? e.message : "Activation failed." });
          await refreshFinancialStatus({ action: "approve_campaign", id: command.id, acknowledged, failure: e instanceof Error ? e.message : "Activation failed." });
        } else {
        setError(
          e instanceof Error
            ? e.message
            : "Action not confirmed; refresh status.",
        );
        }
      }
    } finally {
      setBusy(false);
    }
  };
  const act = (action: string, id?: string, values: object = {}) =>
    perform({ action, id, values });
  const verify = async () => {
    setBusy(true);
    setError("");
    try {
      const token = getAccessToken();
      if (!token) throw Error("Sign in again");
      const factor = (await listMfaFactors(token)).find(
        (f) => f.factor_type === "totp" && f.status === "verified",
      );
      if (!factor)
        throw Error("Set up your admin authenticator in Manual rewards.");
      const challenge = await challengeMfaFactor(factor.id, token);
      await verifyMfaFactor(factor.id, challenge, code, token);
      setCode("");
      if (pending) await perform(pending);
    } catch (e) {
      setError(e instanceof Error ? e.message : "MFA failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="campaign-admin">
      {error && (
        <p className="notice" role="alert">
          {error}
          {statusCheck && <button className="btn" disabled={busy} onClick={() => { setBusy(true); void refreshFinancialStatus(statusCheck).finally(() => setBusy(false)); }}>Refresh status</button>}
        </p>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      {pending && (
        <section className="card">
          <h3>Verify admin authenticator</h3>
          <label className="field">
            Authenticator code
            <input
              className="input"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={8}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
          </label>
          <div className="admin-actions">
            <button className="btn" onClick={() => setPending(null)}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !/^\d{6,8}$/.test(code)}
              onClick={() => void verify()}
            >
              Verify and continue
            </button>
          </div>
        </section>
      )}
      <section className="card">
        <h3>
          {community ? "Community Tasks Management" : "AI EARN Tasks & Quests"}
        </h3>
        <div className="admin-actions">
          {!community && !moderator && (
            <>
              <button
                className="btn btn-primary"
                onClick={() => {
                  setEditing(undefined);
                  setBuilder("task");
                }}
              >
                Create Task
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  setEditing(undefined);
                  setBuilder("quest");
                }}
              >
                Create Quest
              </button>
              <button
                className="btn"
                disabled={busy}
                onClick={() => void act("seed_quest001")}
              >
                Load Quest 001 draft
              </button>
            </>
          )}
          <button
            className="btn"
            disabled={busy}
            onClick={() => void load().catch((e) => setError(e.message))}
          >
            Refresh
          </button>
          {selected && (
            <button className="btn" onClick={() => setSelected(null)}>
              All campaigns
            </button>
          )}
        </div>
        {data && (
          <>
            <p className="help">
              Pending: {data.counts.campaigns} campaigns ·{" "}
              {data.counts.official} official submissions · {data.counts.quest}{" "}
              quest reviews · {data.counts.community} community proofs ·{" "}
              {data.counts.refunds} refunds
            </p>
            <p className="help">
              Official minted {data.analytics.minted} ◆ · Platform revenue{" "}
              {data.analytics.revenue} ◆ · Escrow {data.analytics.escrow} ◆ ·
              Participant payouts {data.analytics.paid} ◆
            </p>
          </>
        )}
      </section>
      {builder && (
        <CampaignBuilder
          key={editing?.id ?? builder}
          kind={builder}
          initial={editing}
          busy={busy}
          onCancel={() => {
            setBuilder(null);
            setEditing(undefined);
          }}
          onSave={(values) =>
            void act(
              editing ? "edit" : `create_${builder}`,
              editing?.id,
              values,
            )
          }
        />
      )}
      <div className="admin-actions">
        {!community && (
          <label className="field">
            Campaign type
            <select
              className="input"
              value={kind}
              onChange={(e) => {
                setKind(e.target.value);
                setPage(0);
              }}
            >
              <option value="official">Tasks & Quests</option>
              <option value="task">Tasks</option>
              <option value="quest">Quests</option>
            </select>
          </label>
        )}
        <label className="field">
          Status filter
          <select
            className="input"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setPage(0);
            }}
          >
            {[
              "all",
              "draft",
              "pending_review",
              "open",
              "closed",
              "hidden",
              "archived",
              "deleted",
            ].map((f) => (
              <option key={f} value={f}>
                {label(f)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {activeCampaigns.map((c) => (
        <section className="card" key={c.id}>
          <div className="campaign-section-head">
            <div>
              <h3>{campaignName(c)}</h3>
              <p>
                {label(c.display_status)}
                {c.hidden ? " · Hidden" : ""}
                {c.archived ? " · Archived" : ""}
                {c.deleted_at ? " · Deleted" : ""} ·{" "}
                {deadline(c.ends_at, serverTime)}
              </p>
            </div>
            <button className="btn" onClick={() => setSelected(c.id)}>
              Details & audit
            </button>
          </div>
          <p>{c.description}</p>
          <p>{c.instructions}</p>
          <p className="help">
            Creator: {c.creator_name} · Max reward {c.max_per_user} ◆ ·{" "}
            {c.approved_completions} approved
          </p>
          {c.funding && (
            <p>
              Funding {c.funding.total} ◆ · Fee {c.funding.fee} ◆ · Reward
              budget {c.funding.budget} ◆ · Escrow {c.funding.escrow} ◆ · Paid{" "}
              {c.funding.paid} ◆ · Refunded {c.funding.refunded} ◆ · Reserved
              slots {c.reserved_slots}
            </p>
          )}
          <ul>
            {c.requirements.map((r) => (
              <li key={r.id}>
                {r.title} · {r.reward} ◆ · {label(r.type)}
                {r.config.plan_rewards
                  ? ` · ${Object.entries(r.config.plan_rewards)
                      .map(([p, n]) => `${p}: ${n}`)
                      .join(", ")}`
                  : ""}
              </li>
            ))}
          </ul>
          <div className="admin-actions">
            {!moderator && (
              <>
                {c.kind !== "community" &&
                  c.status === "draft" &&
                  !c.first_opened_at && (
                    <button
                      className="btn"
                      onClick={() => {
                        setEditing(c);
                        setBuilder(c.kind === "quest" ? "quest" : "task");
                      }}
                    >
                      Edit draft
                    </button>
                  )}
                {c.kind === "community" && c.status === "pending_review" ? (
                  <>
                    <button
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() =>
                        setConfirmation({
                          action: "approve_campaign",
                          id: c.id,
                        })
                      }
                    >
                      Approve campaign
                    </button>
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        setConfirmation({ action: "reject_campaign", id: c.id })
                      }
                    >
                      Reject with full refund
                    </button>
                  </>
                ) : (
                  (c.kind !== "community" || c.funding?.activated_at) &&
                  c.status !== "open" && (
                    <button
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => void act("open", c.id)}
                    >
                      Open
                    </button>
                  )
                )}
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void act("close", c.id)}
                >
                  Close
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void act(c.hidden ? "unhide" : "hide", c.id)}
                >
                  {c.hidden ? "Unhide" : "Hide"}
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      c.archived || c.deleted_at ? "restore" : "archive",
                      c.id,
                    )
                  }
                >
                  {c.archived || c.deleted_at ? "Restore" : "Archive"}
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    setConfirmation({ action: "delete", id: c.id })
                  }
                >
                  Delete
                </button>
                {c.kind === "community" && (
                  <>
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        setConfirmation({ action: "refund", id: c.id })
                      }
                    >
                      Refund unused funds
                    </button>
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() => {
                        operationId.current = crypto.randomUUID();
                        setConfirmation({ action: "fee_refund", id: c.id });
                      }}
                    >
                      Authorize fee refund
                    </button>
                  </>
                )}
              </>
            )}
            {moderator && (
              <button
                className="btn"
                disabled={busy}
                onClick={() => void act("pause", c.id)}
              >
                Pause campaign
              </button>
            )}
          </div>
        </section>
      ))}
      {(filter === "all" || filter === "deleted") && (
        <section className="card campaign-deleted-section" aria-labelledby="deleted-campaigns-heading">
          <h3 id="deleted-campaigns-heading">Deleted tasks &amp; quests</h3>
          {deletedCampaigns.length === 0 ? (
            <p className="help">No deleted tasks or quests.</p>
          ) : (
            <ul className="campaign-deleted-list">
              {deletedCampaigns.map((campaign) => (
                <li key={campaign.id}>
                  <span>{campaignName(campaign)}</span>
                  {!moderator && <button className="btn" disabled={busy} onClick={() => void act("restore", campaign.id)}>Restore</button>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {confirmation && (
        <section
          className="card"
          role="region"
          aria-label="Confirm campaign action"
        >
          <h3>Confirm {label(confirmation.action)}</h3>
          <p>
            {confirmation.action === "delete"
              ? "This closes and removes public discovery. Financial history, evidence, pending reviews and earned claims are preserved."
              : confirmation.action === "approve_campaign"
                ? "Activation transfers the quoted platform fee and starts the funded campaign duration."
                : "Refunds preserve participant escrow, pending reviews and approved claims. Rejected campaigns receive the full never-activated funding."}
          </p>
          {["reject_campaign", "fee_refund", "refund"].includes(
            confirmation.action,
          ) && (
            <label className="field">
              Reason
              <textarea
                className="input"
                maxLength={1000}
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
              />
            </label>
          )}
          {confirmation.action === "fee_refund" && (
            <label className="field">
              Whole diamonds to refund
              <input
                className="input"
                type="number"
                min={1}
                step={1}
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value)}
              />
            </label>
          )}
          <div className="admin-actions">
            <button className="btn" onClick={() => setConfirmation(null)}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={
                busy ||
                (["reject_campaign", "fee_refund"].includes(
                  confirmation.action,
                ) &&
                  refundReason.trim().length < 8) ||
                (confirmation.action === "fee_refund" &&
                  Number(refundAmount) <= 0)
              }
              onClick={() =>
                void act(confirmation.action, confirmation.id, {
                  reason: refundReason,
                  ...(confirmation.action === "fee_refund"
                    ? {
                        amount: Number(refundAmount),
                        operation_id: operationId.current,
                      }
                    : {}),
                })
              }
            >
              Confirm action
            </button>
          </div>
        </section>
      )}
      <section className="card">
        <h3>Manual review queue</h3>
        {data?.reviews.map((s) => (
          <Review key={s.id} s={s} busy={busy} act={act} />
        ))}
        {data?.reviews.length === 0 && (
          <p>No pending submissions on this page.</p>
        )}
      </section>
      {community && (!moderator ? <PlatformWalletPanel/> : <TreasuryBalance/>)}
      {community && !moderator && data?.pricing && (
        <PricingForm
          pricing={data.pricing}
          busy={busy}
          save={(values) => void act("pricing", undefined, values)}
        />
      )}
      {data?.refunds.length ? (
        <section className="card">
          <h3>Refund requests</h3>
          {data.refunds.map((r) => (
            <p key={r.campaign_id}>
              <button
                className="btn"
                onClick={() => setSelected(r.campaign_id)}
              >
                View campaign
              </button>{" "}
              {r.reason}
            </p>
          ))}
        </section>
      ) : null}
      {selected && (
        <section className="card">
          <h3>Audit records</h3>
          <pre className="campaign-json">
            {JSON.stringify(
              {
                participants: data?.participants,
                claims: data?.claimRecords,
                submissions: data?.submissionRecords,
                transfers: data?.transferRecords,
                audit: data?.audit,
              },
              null,
              2,
            )}
          </pre>
        </section>
      )}
      <div className="admin-actions">
        <button
          className="btn"
          disabled={!page}
          onClick={() => setPage(page - 1)}
        >
          Previous
        </button>
        <span>Page {page + 1}</span>
        <button
          className="btn"
          disabled={!data?.hasMore && (data?.reviews.length ?? 0) < 25}
          onClick={() => setPage(page + 1)}
        >
          Next
        </button>
      </div>
    </div>
  );
}
function Review({
  s,
  busy,
  act,
}: {
  s: Submission;
  busy: boolean;
  act: (action: string, id: string, values: object) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  return (
    <article className="campaign-rule">
      <h4>
        {s.title} · {label(s.status)}
      </h4>
      <p>{s.instructions}</p>
      <p className="help">
        Participant {s.user_id} · {new Date(s.submitted_at).toLocaleString()} ·
        Deadline {s.ends_at ? new Date(s.ends_at).toLocaleString() : "None"} ·
        Reward {s.reward} ◆
      </p>
      {s.config?.instructions && <p>{s.config.instructions}</p>}
      {Object.entries(s.proof).map(([k, v]) => (
        <p key={k}>
          {label(k)}:{" "}
          {k.endsWith("url") && v.startsWith("https://") ? (
            <a href={v} target="_blank" rel="noopener noreferrer">
              {v}
            </a>
          ) : (
            v
          )}
        </p>
      ))}
      <p className="help">
        Verify public evidence, originality and required disclosures. A
        confirmation alone does not verify external activity. No X API
        verification is available.
      </p>
      <label className="field">
        Review reason
        <textarea
          className="input"
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <div className="admin-actions">
        {["approved", "rejected", "clarification", "unverifiable"].map(
          (decision) => (
            <button
              key={decision}
              className={`btn ${decision === "approved" ? "btn-primary" : ""}`}
              disabled={
                busy || (decision !== "approved" && reason.trim().length < 3)
              }
              onClick={() => void act("review", s.id, { decision, reason })}
            >
              {decision === "approved"
                ? "Approve"
                : decision === "rejected"
                  ? "Reject"
                  : decision === "clarification"
                    ? "Request clarification"
                    : "Mark unverifiable"}
            </button>
          ),
        )}
      </div>
    </article>
  );
}
function PricingForm({
  pricing,
  busy,
  save,
}: {
  pricing: Pricing;
  busy: boolean;
  save: (v: object) => void;
}) {
  const [v, setV] = useState(pricing),
    [packages, setPackages] = useState(
      JSON.stringify(pricing.packages, null, 2),
    ),
    [error, setError] = useState("");
  const loadedPricingId = useRef(pricing.id);
  useEffect(() => {
    if (loadedPricingId.current === pricing.id) return;
    loadedPricingId.current = pricing.id;
    setV(pricing);
    setPackages(JSON.stringify(pricing.packages, null, 2));
    setError("");
  }, [pricing]);
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        try {
          if (v.enabled && !v.platform_user_id?.trim()) {
            setError("Configure a separate platform treasury account before enabling new community funding.");
            return;
          }
          if (v.enabled && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v.platform_user_id?.trim() ?? "")) {
            setError("Enter a valid platform treasury user UUID before enabling new community funding.");
            return;
          }
          setError("");
          save({
            enabled: v.enabled,
            fee_bps: v.fee_bps,
            minimum_reward: v.minimum_reward ?? 5,
            moderator_reviews: v.moderator_reviews ?? true,
            packages: JSON.parse(packages),
            allowed_types: v.allowed_types,
            policy_authorization: v.policy_authorization,
            min_participants: v.min_participants,
            max_participants: v.max_participants,
            durations: v.durations,
            max_funding: v.max_funding,
            platform_user_id: v.platform_user_id,
          });
        } catch {
          setError("Enter valid package JSON.");
        }
      }}
    >
      <h3>Community pricing configuration</h3>
      <p className="help">
        New versions affect new quotes only. Existing funded snapshots remain
        fixed. Community funding should be enabled only after staging
        transaction tests and treasury configuration.
      </p>
      {error && <p role="alert">{error}</p>}
      <label className="campaign-check">
        <input
          type="checkbox"
          checked={v.enabled}
          onChange={(e) => setV({ ...v, enabled: e.target.checked })}
        />{" "}
        Enable new community funding
      </label>
      <label className="field">
        Minimum participant reward
        <input
          className="input"
          type="number"
          min={1}
          max={1000000}
          value={v.minimum_reward ?? 5}
          onChange={(e) =>
            setV({ ...v, minimum_reward: Number(e.target.value) })
          }
        />
      </label>
      <label className="campaign-check">
        <input
          type="checkbox"
          checked={v.moderator_reviews ?? true}
          onChange={(e) => setV({ ...v, moderator_reviews: e.target.checked })}
        />{" "}
        Allow staff moderators to review campaign evidence
      </label>
      <div className="campaign-form-grid">
        <label className="field">
          Platform fee (basis points; 3000 = 30%)
          <input
            className="input"
            type="number"
            min={0}
            max={9999}
            value={v.fee_bps}
            onChange={(e) => setV({ ...v, fee_bps: Number(e.target.value) })}
          />
        </label>
        <label className="field">
          Platform wallet user UUID
          <input
            className="input"
            value={v.platform_user_id ?? ""}
            onChange={(e) =>
              setV({ ...v, platform_user_id: e.target.value || null })
            }
          />
        </label>
        {(["min_participants", "max_participants", "max_funding"] as const).map(
          (key) => (
            <label className="field" key={key}>
              {label(key)}
              <input
                className="input"
                type="number"
                min={1}
                step={1}
                value={v[key]}
                onChange={(e) => setV({ ...v, [key]: Number(e.target.value) })}
              />
            </label>
          ),
        )}
        <label className="field">
          Duration options (hours, comma separated)
          <input
            className="input"
            value={v.durations.join(",")}
            onChange={(e) =>
              setV({ ...v, durations: e.target.value.split(",").map(Number) })
            }
          />
        </label>
      </div>
      <label className="field">
        Reward packages (versioned JSON)
        <textarea
          className="input campaign-json"
          rows={12}
          value={packages}
          onChange={(e) => setPackages(e.target.value)}
        />
      </label>
      <p>Allowed categories</p>
      <div className="admin-actions">
        {[
          "sponsored_post",
          "independent_review",
          "community_feedback",
          "follow",
          "like",
          "repost",
          "comment",
          "quote",
        ].map((type) => (
          <label key={type} className="campaign-check">
            <input
              type="checkbox"
              checked={v.allowed_types.includes(type)}
              onChange={(e) =>
                setV({
                  ...v,
                  allowed_types: e.target.checked
                    ? [...v.allowed_types, type]
                    : v.allowed_types.filter((x) => x !== type),
                })
              }
            />
            {label(type)}
          </label>
        ))}
      </div>
      <button className="btn btn-primary" disabled={busy}>
        Save audited pricing version
      </button>
    </form>
  );
}
