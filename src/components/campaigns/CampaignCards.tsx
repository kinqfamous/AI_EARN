"use client";
import Link from "next/link";
import { useCampaignClock } from "./useCampaignClock";
import { useEffect, useState } from "react";
import { useCampaignListing } from "./useCampaignListing";
import {
  campaignName,
  deadline,
  label,
} from "./client";
export function CampaignCards({ community = false, onInitialSettled }: { community?: boolean; onInitialSettled?: () => void }) {
  const [page, setPage] = useState(0);
  const { data, error, loading, retry } = useCampaignListing(community, page);
  useEffect(() => { if (!loading || data) onInitialSettled?.(); }, [data, loading, onInitialSettled]);
  const clock = useCampaignClock(data?.serverTime);
  const unverified = loading || !!error;
  const cards = (
    <>
      {error && (
        <p className="notice campaign-list-notice" role="alert">
          {error}{" "}
          <button className="btn" disabled={loading} onClick={retry}>
            Retry
          </button>
        </p>
      )}
      {data && (
        <>
          {error && data && <p className="help campaign-list-notice" role="status">Saved listings are shown. Availability, rewards and eligibility need confirmation in task details.</p>}
          {data.campaigns.map((c) => (
            <article className="card earn-activity campaign-list-card" key={c.id}>
              <div className="earn-activity-copy">
                <p className="eyebrow">
                  {c.kind === "community" ? label(c.category) : label(c.kind)} ·{" "}
                  {unverified ? 'Checking status' : label(c.display_status)}
                </p>
                <h4>{campaignName(c)}</h4>
                <p>{c.description}</p>
                {!unverified && (community ? (
                  <>
                    <p className="help">
                      By {c.creator_name} · {c.funding?.reward} ◆ per approval
                    </p>
                    <p className="help">
                      {Math.max(
                        0,
                        (c.funding?.quantity ?? 0) - c.reserved_slots,
                      )}{" "}
                      slots available · {c.approved_completions} approved
                    </p>
                  </>
                ) : (
                  <>
                    <p className="help">
                      Up to {c.max_per_user} ◆ ·{" "}
                      {c.audience === "subscribers"
                        ? "Subscribers only"
                        : "Everyone"}
                    </p>
                    <p className="help">
                      {c.requirements.some((r) =>
                        ["social_submission", "custom_manual"].includes(r.type),
                      )
                        ? "Manual team review"
                        : "Verified platform events"}
                    </p>
                    {c.participation && (
                      <p className="help">
                        {c.entitlements.length} earned reward
                        {c.entitlements.length === 1 ? "" : "s"}
                      </p>
                    )}
                  </>
                ))}
                <p className="help">{unverified ? 'Open details to check current availability.' : deadline(c.ends_at, clock)}</p>
              </div>
              <Link
                className="btn btn-primary"
                href={`/earn-more/campaigns/${c.id}`}
              >
                View {c.kind === "quest" ? "Quest" : "Task"}
              </Link>
            </article>
          ))}
          {data.campaigns.length === 0 && (
            <p className="help" role={unverified ? 'status' : undefined}>{unverified ? `No saved ${community ? 'community tasks' : 'tasks or quests'} are listed. Current availability is being checked.` : community ? 'No community tasks are available yet.' : 'No tasks or quests are available yet.'}</p>
          )}
          {(page > 0 || data.hasMore) && (
            <div className="admin-actions">
              <button
                className="btn"
                disabled={!page || loading}
                onClick={() => setPage(page - 1)}
              >
                Previous
              </button>
              <span>Page {page + 1}</span>
              <button
                className="btn"
                disabled={!data.hasMore || loading}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
  if (!community) return cards;
  return (
    <section
      className="earn-hub-section"
      aria-labelledby="community-tasks-heading"
    >
      <div className="campaign-section-head">
        <div>
          <h3 id="community-tasks-heading">Community Tasks</h3>
          <p>Explore tasks created and funded by the AI EARN community.</p>
        </div>
        <Link href="/earn-more/campaigns/create" className="btn btn-primary">
          Create Task
        </Link>
      </div>
      <div className="admin-actions">
        <Link className="btn" href="/earn-more/campaigns/history?scope=created">
          My Created Tasks
        </Link>
        <Link
          className="btn"
          href="/earn-more/campaigns/history?scope=participations"
        >
          My Participations
        </Link>
        <Link className="btn" href="/earn-more/campaigns/history?scope=claims">
          My Claims
        </Link>
      </div>
      <div className="earn-activity-grid">{cards}</div>
    </section>
  );
}
