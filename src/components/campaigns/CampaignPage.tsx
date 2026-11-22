"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useCampaignClock } from "./useCampaignClock";
import { DiamondLoader } from "@/components/DiamondLoader";
import { CommunityCreate } from "./CommunityCreate";
import {
  campaignApi,
  campaignName,
  deadline,
  label,
  type Campaign,
  type Snapshot,
  type Requirement,
} from "./client";
export function CampaignPage({ path }: { path: string }) {
  const id = path.split("/")[3],
    history = id === "history";
  const [data, setData] = useState<Snapshot | null>(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [page, setPage] = useState(0);
  const [scope, setScope] = useState("claims");
  const actionInFlight = useRef(false);
  useEffect(() => {
    if (history) {
      const s = new URLSearchParams(window.location.search).get("scope");
      if (s && ["created", "participations", "claims"].includes(s)) setScope(s);
    }
  }, [history]);
  const clock = useCampaignClock(data?.serverTime);
  const load = useCallback(async () => {
    if (id === "create") return;
    const query = new URLSearchParams({
      page: String(page),
      ...(history ? { scope } : { id }),
    });
    const current = await campaignApi(`/api/campaigns?${query}`);
    setData(current);
    return current;
  }, [id, history, scope, page]);
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, [load]);
  const act = async (action: string, target = id, values: object = {}) => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await campaignApi("/api/campaigns", { action, id: target, values });
      setMessage("Action saved.");
      if (action === "claim")
        window.dispatchEvent(new Event("diamond-wallet-changed"));
      await load();
    } catch (e) {
      setError(
        e instanceof TypeError
          ? "A network problem interrupted the request. Your proof is still here. Refresh task status before retrying."
          : e instanceof Error
          ? e.message
          : "Action was not confirmed. Refresh to check status.",
      );
    } finally {
      actionInFlight.current = false;
      setBusy(false);
    }
  };
  if (id === "create") return <CommunityCreate />;
  return (
    <div className="earn-page campaign-page">
      <Link className="btn" href="/earn-more">
        Back to Earn More
      </Link>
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
        className="btn"
        disabled={busy}
        onClick={() => void load().catch((e) => setError(e.message))}
      >
        Refresh status
      </button>
      {history ? (
        <>
          <header className="pagehead">
            <h2>My Task History</h2>
          </header>
          <div className="admin-actions">
            {[
              ["created", "My Created Tasks"],
              ["participations", "My Participations"],
              ["claims", "My Claims"],
            ].map(([value, title]) => (
              <button
                key={value}
                className={`btn ${scope === value ? "btn-primary" : ""}`}
                onClick={() => {
                  setScope(value);
                  setPage(0);
                }}
              >
                {title}
              </button>
            ))}
          </div>
          {data?.campaigns.map((c) => (
            <section className="card" key={c.id}>
              <h3>
                <Link href={`/earn-more/campaigns/${c.id}`}>
                  {campaignName(c)}
                </Link>
              </h3>
              <p>
                {label(c.display_status)} · {deadline(c.ends_at, clock)}
              </p>
              {c.funding && (
                <p>
                  Funded {c.funding.total} ◆ · Fee {c.funding.fee} ◆ · Reward
                  pool {c.funding.budget} ◆ · Paid {c.funding.paid} ◆ · Escrow{" "}
                  {c.funding.escrow} ◆ · Refunded {c.funding.refunded} ◆ ·
                  Approved {c.approved_completions} · Reserved{" "}
                  {c.reserved_slots}
                </p>
              )}
              <Claims campaign={c} busy={busy} act={act} />
            </section>
          ))}
          {data?.campaigns.length === 0 && <p>No tasks in this view yet.</p>}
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
              disabled={!data?.hasMore}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </div>
        </>
      ) : data?.campaigns[0] ? (
        <Details
          campaign={data.campaigns[0]}
          serverTime={clock ?? data.serverTime}
          busy={busy}
          act={act}
        />
      ) : data ? (
        <p>Campaign not available to this account.</p>
      ) : (
        <DiamondLoader />
      )}
    </div>
  );
}
type Action = (action: string, id?: string, values?: object) => Promise<void>;
function Claims({
  campaign,
  busy,
  act,
}: {
  campaign: Campaign;
  busy: boolean;
  act: Action;
}) {
  return (
    <div className="admin-actions">
      {campaign.entitlements.map((e) =>
        e.claimed ? (
          <span className="help" key={e.id}>
            {e.amount} ◆ claimed
          </span>
        ) : (
          <button
            key={e.id}
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void act("claim", e.id)}
          >
            Claim {e.amount} Diamonds
          </button>
        ),
      )}
    </div>
  );
}
function Details({
  campaign: c,
  serverTime,
  busy,
  act,
}: {
  campaign: Campaign;
  serverTime: string;
  busy: boolean;
  act: Action;
}) {
  const [cancelConfirm, setCancelConfirm] = useState(false);
  return (
    <>
      <header className="pagehead">
        <h2>{campaignName(c)}</h2>
        <p>{c.description}</p>
      </header>
      <section className="card">
        <p className="eyebrow">
          {label(c.display_status)} ·{" "}
          {c.audience === "subscribers" ? "Subscribers only" : "Everyone"}
        </p>
        <p>{deadline(c.ends_at, serverTime)}</p>
        <p>{c.instructions}</p>
        {c.destination_url && (
          <a
            className="btn"
            href={c.destination_url}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open task destination
          </a>
        )}
        <p className="help">
          {c.kind === "community"
            ? `Created by ${c.creator_name} · ${c.funding?.reward} ◆ per approval · ${Math.max(0, (c.funding?.quantity ?? 0) - c.reserved_slots)} slots available · ${c.approved_completions} approved`
            : `Up to ${c.max_per_user} diamonds across independently verified requirements.`}
        </p>
        {c.audience === "subscribers" && (
          <Link className="btn" href="/premium">
            View subscription options
          </Link>
        )}
        <div className="admin-actions">
          {c.display_status === "open" && (
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void act("join", c.id)}
            >
              {c.participation
                ? "Renew slot / check participation"
                : "Join campaign"}
            </button>
          )}
          {c.participation && c.kind !== "community" && (
            <button
              className="btn"
              disabled={busy}
              onClick={() => void act("refresh", c.id)}
            >
              Check verified progress
            </button>
          )}
        </div>
        {c.participation?.reserved_until && (
          <p className="help">
            Slot reserved until{" "}
            {new Date(c.participation.reserved_until).toLocaleString()}. Submit
            proof before this time.
          </p>
        )}
        <Claims campaign={c} busy={busy} act={act} />
      </section>
      {c.requirements.map((r) => (
        <RequirementView key={r.id} r={r} c={c} busy={busy} act={act} />
      ))}
      {c.funding?.total !== undefined && (
        <section className="card">
          <h3>Creator funding</h3>
          <p>
            Total {c.funding.total} ◆ · Fee {c.funding.fee} ◆ · Reward pool{" "}
            {c.funding.budget} ◆
          </p>
          <p>
            Paid {c.funding.paid} ◆ · Remaining escrow {c.funding.escrow} ◆ ·
            Refunded {c.funding.refunded} ◆
          </p>
          <p className="help">
            Cancellation stops new participation. The team reconciles pending
            reviews and approved claims before releasing unused funds.
          </p>
          <label className="campaign-check">
            <input
              type="checkbox"
              checked={cancelConfirm}
              onChange={(e) => setCancelConfirm(e.target.checked)}
            />{" "}
            Request cancellation and stop new participation.
          </label>
          <button
            className="btn"
            disabled={busy || !cancelConfirm}
            onClick={() =>
              void act("cancel", c.id, {
                reason:
                  "Creator requested cancellation and unused budget refund",
              })
            }
          >
            Request cancellation
          </button>
        </section>
      )}
    </>
  );
}
function RequirementView({
  r,
  c,
  busy,
  act,
}: {
  r: Requirement;
  c: Campaign;
  busy: boolean;
  act: Action;
}) {
  const [proof, setProof] = useState<Record<string, string>>({}),
    [reason, setReason] = useState("");
  const s = c.submissions.find((x) => x.requirement_id === r.id),
    progress =
      c.progress.find((p) => p.requirement_id === r.id)?.current_value ?? 0;
  const fields = r.config.proof_fields ?? [];
  const requiresManualProof = r.type === "social_submission" || r.type === "custom_manual";
  const isAutomatic = r.type === "subscription_purchase" || r.type === "referral_milestone" || r.type === "internal_chat";
  const slotActive = c.kind !== "community" || Boolean(
    c.participation?.reserved_until && Date.parse(c.participation.reserved_until) > Date.now(),
  );
  return (
    <section className="card">
      <h3>{r.title}</h3>
      <p>
        {r.reward} ◆ maximum · {label(r.type)}
      </p>
      {r.config.instructions && <p><strong>Proof instructions:</strong> {r.config.instructions}</p>}
      {r.config.disclosure && (
        <p className="help">
          Include appropriate promotional disclosure in compensated content.
        </p>
      )}
      {r.config.plan_rewards && (
        <ul>
          {Object.entries(r.config.plan_rewards).map(([plan, reward]) => (
            <li key={plan}>
              {label(plan)}: {reward} ◆
            </li>
          ))}
        </ul>
      )}
      {r.type === "subscription_purchase" && (
        <p className="help">
          Only new eligible purchases verified during open campaign periods
          qualify. Higher tiers award only the difference from prior
          entitlements.
        </p>
      )}
      {r.type === "referral_milestone" && (
        <>
          <p>
            {Math.min(progress, r.config.target ?? 5)}/{r.config.target ?? 5}{" "}
            verified referrals
          </p>
          <p className="help">
            New accounts must be attributed to you, verify email and complete an
            eligible conversation within campaign rules. Referred users can use
            Free.
          </p>
        </>
      )}
      {s ? (
        <>
          <p>
            Status: {s.status === "approved" ? "Approved · reward available to claim" : label(s.status)}
            {s.reason ? ` · ${s.reason}` : ""}
          </p>
          {s.status === "approved" && <p className="help">Your submission is approved. Claim the available Diamonds above to credit them to your wallet.</p>}
          {["rejected", "unverifiable", "clarification"].includes(s.status) && (
            <>
              <label className="field">
                {s.status === "clarification"
                  ? "Clarification"
                  : "Appeal reason"}
                <textarea
                  className="input"
                  maxLength={1000}
                  minLength={8}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <button
                className="btn"
                disabled={busy || reason.trim().length < 8}
                onClick={() =>
                  void act(
                    s.status === "clarification" ? "resubmit" : "appeal",
                    s.id,
                    { reason },
                  )
                }
              >
                {s.status === "clarification"
                  ? "Send clarification"
                  : "Request team appeal"}
              </button>
            </>
          )}
        </>
      ) : requiresManualProof ? (
        fields.length > 0 ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void act("submit", c.id, { requirement_id: r.id, proof });
            }}
          >
            <h4>Your submission</h4>
            <p className="help">Provide the requested evidence. The team reviews submissions before any reward is made available.</p>
            {c.kind === "community" && !c.participation && <p className="notice" role="status">Join this task first to reserve a participant slot. Your entered proof will stay here while you join.</p>}
            {c.kind === "community" && c.participation && !slotActive && <p className="notice" role="status">Your slot reservation has expired. Renew your slot above before submitting.</p>}
            {fields.map((field) =>
              field === "confirmation" ? (
                <label key={field} className="campaign-check">
                  <input
                    type="checkbox"
                    required
                    checked={proof[field] === "true"}
                    onChange={(e) =>
                      setProof({
                        ...proof,
                        [field]: e.target.checked ? "true" : "",
                      })
                    }
                  />{" "}
                  I confirm my submission is accurate.
                </label>
              ) : (
                <label className="field" key={field}>
                  {field === "public_url" ? "Public URL" : field === "x_post_url" ? "X post URL" : field === "x_username" ? "X username" : field === "response" ? "Written response" : label(field)}
                  {field === "response" ? (
                    <textarea
                      className="input"
                      required
                      maxLength={2000}
                      value={proof[field] ?? ""}
                      onChange={(e) =>
                        setProof({ ...proof, [field]: e.target.value })
                      }
                    />
                  ) : (
                    <input
                      className="input"
                      required
                      type={field.endsWith("url") ? "url" : "text"}
                      maxLength={field === "x_username" ? 15 : 2000}
                      value={proof[field] ?? ""}
                      onChange={(e) =>
                        setProof({ ...proof, [field]: e.target.value })
                      }
                    />
                  )}
                </label>
              ),
            )}
            <button
              className="btn btn-primary"
              disabled={busy || (c.kind === "community" && (!c.participation || !slotActive)) || c.display_status !== "open"}
            >
              {busy ? "Submitting…" : c.kind === "community" && !c.participation ? "Join task to reserve a slot" : "Submit for Review"}
            </button>
          </form>
        ) : <p className="notice" role="status">Submission requirements are not configured for this task. Contact the task creator or AI EARN support so they can correct the task setup.</p>
      ) : isAutomatic && <p className="help">This activity is verified automatically. No proof submission is needed.</p>}
    </section>
  );
}
