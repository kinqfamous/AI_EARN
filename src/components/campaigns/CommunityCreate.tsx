"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { campaignApi, label, type Pricing, type Campaign } from "./client";
export function CommunityCreate() {
  const [pricing, setPricing] = useState<Pricing | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [step, setStep] = useState(1),
    [campaign, setCampaign] = useState<Campaign | null>(null),
    [confirmed, setConfirmed] = useState(false);
  const [form, setForm] = useState({
    title: "",
    description: "",
    instructions: "",
    destination_url: "",
    category: "sponsored_post",
    package_id: "basic",
    quantity: 10,
    duration_hours: 24,
  });
  useEffect(() => {
    void campaignApi("/api/campaigns?kind=community")
      .then((data) => {
        setPricing(data.pricing);
        setForm((f) => ({
          ...f,
          category: data.pricing.allowed_types[0] ?? "others",
          package_id:
            data.pricing.packages.find((p: { enabled: boolean }) => p.enabled)
              ?.id ?? "",
          duration_hours: data.pricing.durations[0] ?? 24,
        }));
      })
      .catch((e) => setError(e.message));
  }, []);
  const update = (key: string, value: string | number) =>
    setForm({ ...form, [key]: value });
  const quote = async () => {
    setBusy(true);
    setError("");
    try {
      const data = await campaignApi("/api/campaigns", {
        action: "community_quote",
        values: form,
      });
      setCampaign({ ...data.result.campaign, funding: data.result.quote });
      setStep(3);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Quote failed");
    } finally {
      setBusy(false);
    }
  };
  const fund = async () => {
    if (!campaign) return;
    setBusy(true);
    setError("");
    try {
      await campaignApi("/api/campaigns", {
        action: "fund",
        id: campaign.id,
        values: { confirmed },
      });
      window.location.assign(`/earn-more/campaigns/${campaign.id}`);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Funding was not confirmed. Refresh your task status.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="earn-page campaign-page">
      <Link className="btn" href="/earn-more">
        Back to Earn More
      </Link>
      <header className="pagehead">
        <h2>Create Community Task</h2>
        <p>
          Step {step} of 3 · Category, deliverables, then funding confirmation
        </p>
      </header>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {!pricing ? (
        <p role="status">Loading campaign settings…</p>
      ) : !pricing.enabled ? (
        <section className="card">
          <p>Community campaign funding is awaiting activation by the team.</p>
          <a
            href="https://x.com/AiearnChat"
            target="_blank"
            rel="noopener noreferrer"
          >
            Contact @AiearnChat
          </a>
        </section>
      ) : (
        <section className="card">
          {step === 1 && (
            <>
              <label className="field">
                Task category
                <select
                  className="input"
                  value={form.category}
                  onChange={(e) => update("category", e.target.value)}
                >
                  {pricing.allowed_types.map((type) => (
                    <option key={type} value={type}>
                      {label(type)}
                    </option>
                  ))}
                  <option value="others">Others</option>
                </select>
              </label>
              {form.category === "others" ? (
                <p>
                  Custom tasks are arranged directly with the AI EARN team.{" "}
                  <a
                    href="https://x.com/AiearnChat"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Contact @AiearnChat
                  </a>
                </p>
              ) : (
                <>
                  <p className="help">
                    All proof is reviewed by the team. A visit confirmation does
                    not verify an external action.
                  </p>
                  <button
                    className="btn btn-primary"
                    onClick={() => setStep(2)}
                  >
                    Continue
                  </button>
                </>
              )}
            </>
          )}
          {step === 2 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void quote();
              }}
            >
              <div className="campaign-form-grid">
                <label className="field">
                  Task title
                  <input
                    className="input"
                    required
                    minLength={3}
                    maxLength={120}
                    value={form.title}
                    onChange={(e) => update("title", e.target.value)}
                  />
                </label>
                <label className="field">
                  Target X account or public destination
                  <input
                    className="input"
                    type="url"
                    required
                    maxLength={2000}
                    placeholder="https://x.com/..."
                    value={form.destination_url}
                    onChange={(e) => update("destination_url", e.target.value)}
                  />
                </label>
                <label className="field">
                  Description
                  <textarea
                    className="input"
                    required
                    minLength={3}
                    maxLength={4000}
                    value={form.description}
                    onChange={(e) => update("description", e.target.value)}
                  />
                </label>
                <label className="field">
                  Deliverables, participant requirements and instructions
                  <textarea
                    className="input"
                    required
                    minLength={3}
                    maxLength={8000}
                    value={form.instructions}
                    onChange={(e) => update("instructions", e.target.value)}
                  />
                </label>
                <label className="field">
                  Reward package
                  <select
                    className="input"
                    value={form.package_id}
                    onChange={(e) => update("package_id", e.target.value)}
                  >
                    {pricing.packages
                      .filter((p) => p.enabled)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.reward} ◆
                        </option>
                      ))}
                  </select>
                </label>
                <label className="field">
                  Exact participant quantity
                  <input
                    className="input"
                    type="number"
                    step={1}
                    min={pricing.min_participants}
                    max={pricing.max_participants}
                    required
                    value={form.quantity}
                    onChange={(e) => update("quantity", Number(e.target.value))}
                  />
                </label>
                <label className="field">
                  Duration from activation
                  <select
                    className="input"
                    value={form.duration_hours}
                    onChange={(e) =>
                      update("duration_hours", Number(e.target.value))
                    }
                  >
                    {pricing.durations.map((hours) => (
                      <option key={hours} value={hours}>
                        {hours} hours
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="help">
                Package requirements:{" "}
                {
                  pricing.packages.find((p) => p.id === form.package_id)
                    ?.requirements
                }
              </p>
              <div className="admin-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setStep(1)}
                >
                  Back
                </button>
                <button className="btn btn-primary" disabled={busy}>
                  {busy ? "Calculating…" : "Review exact quote"}
                </button>
              </div>
            </form>
          )}
          {step === 3 && campaign?.funding && (
            <>
              <h3>Confirm funding</h3>
              <p>{campaign.title}</p>
              <dl className="campaign-summary">
                <dt>Package</dt>
                <dd>{form.package_id}</dd>
                <dt>Participants</dt>
                <dd>{campaign.funding.quantity}</dd>
                <dt>Reward per approval</dt>
                <dd>{campaign.funding.reward} ◆</dd>
                <dt>Participant reward pool</dt>
                <dd>{campaign.funding.budget} ◆</dd>
                <dt>Platform fee ({pricing.fee_bps / 100}%)</dt>
                <dd>{campaign.funding.fee} ◆</dd>
                <dt>Total payment</dt>
                <dd>
                  <strong>{campaign.funding.total} ◆</strong>
                </dd>
                <dt>Duration</dt>
                <dd>{campaign.funding.duration_hours} hours from approval</dd>
              </dl>
              <p className="help">
                Payment is rounded up to whole diamonds, so the effective fee
                may be slightly higher. This quote expires in 15 minutes. Team
                approval is required before activation.
              </p>
              <p>
                Rejected campaigns receive a full refund. After activation the
                platform fee is non-refundable by default; unused reward funds
                can be refunded after pending obligations are resolved.
              </p>
              <label className="campaign-check">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />{" "}
                I confirm the exact payment, approval process and refund terms.
              </label>
              <div className="admin-actions">
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    setStep(2);
                    setConfirmed(false);
                  }}
                >
                  Edit
                </button>
                <button
                  className="btn btn-primary"
                  disabled={busy || !confirmed}
                  onClick={() => void fund()}
                >
                  {busy
                    ? "Confirming…"
                    : `Fund ${campaign.funding.total} Diamonds`}
                </button>
                <Link
                  className="btn"
                  href={`/earn-more/campaigns/${campaign.id}`}
                >
                  Check task status
                </Link>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
