"use client";
import { useState } from "react";
import { label, type Campaign } from "./client";
type Rule = {
  title: string;
  type: string;
  reward: number;
  config: {
    proof_fields?: string[];
    plan_rewards?: Record<string, number>;
    target?: number;
    instructions?: string;
  };
};
const rule = (): Rule => ({
  title: "New manual requirement",
  type: "custom_manual",
  reward: 10,
  config: { proof_fields: ["public_url"] },
});
export function CampaignBuilder({
  kind,
  initial,
  onSave,
  onCancel,
  busy,
}: {
  kind: "task" | "quest";
  initial?: Campaign;
  onSave: (values: object) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const [category, setCategory] = useState(initial?.category ?? "general"),
    [hidden, setHidden] = useState(initial?.hidden ?? false);
  const [title, setTitle] = useState(initial?.title ?? ""),
    [description, setDescription] = useState(initial?.description ?? ""),
    [instructions, setInstructions] = useState(initial?.instructions ?? ""),
    [audience, setAudience] = useState(initial?.audience ?? "everyone"),
    [url, setUrl] = useState(initial?.destination_url ?? ""),
    [budget, setBudget] = useState(initial?.budget?.toString() ?? ""),
    [limit, setLimit] = useState(initial?.max_participants?.toString() ?? ""),
    [end, setEnd] = useState(
      initial?.ends_at
        ? new Date(
            Date.parse(initial.ends_at) -
              new Date(initial.ends_at).getTimezoneOffset() * 60000,
          )
            .toISOString()
            .slice(0, 16)
        : "",
    ),
    [rules, setRules] = useState<Rule[]>(initial?.requirements ?? [rule()]),
    [preview, setPreview] = useState(false);
  const update = (i: number, changes: Partial<Rule>) =>
    setRules(rules.map((r, n) => (n === i ? { ...r, ...changes } : r)));
  const values = {
    category,
    hidden,
    title,
    description,
    instructions,
    destination_url: url,
    audience,
    max_per_user: rules.reduce((n, r) => n + r.reward, 0),
    budget: budget ? Number(budget) : null,
    max_participants: limit ? Number(limit) : null,
    ends_at: end ? new Date(end).toISOString() : null,
    requirements: rules.map(({ title, type, reward, config }) => ({
      title,
      type,
      reward,
      config,
    })),
  };
  return (
    <form
      className="card campaign-builder"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(values);
      }}
    >
      <h3>
        {initial
          ? "Edit draft"
          : `Create ${kind === "quest" ? "Quest" : "Task"}`}
      </h3>
      <div className="campaign-form-grid">
        <label className="field">
          Task category
          <input
            className="input"
            required
            maxLength={80}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          />
        </label>
        <label className="campaign-check">
          <input
            type="checkbox"
            checked={hidden}
            onChange={(e) => setHidden(e.target.checked)}
          />{" "}
          Hide from public discovery
        </label>
        <label className="field">
          Title
          <input
            className="input"
            required
            minLength={3}
            maxLength={120}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="field">
          Audience
          <select
            className="input"
            value={audience}
            onChange={(e) => setAudience(e.target.value)}
          >
            <option value="everyone">Everyone</option>
            <option value="subscribers">Subscribers only</option>
          </select>
        </label>
        <label className="field">
          Description
          <textarea
            className="input"
            required
            minLength={3}
            maxLength={4000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <label className="field">
          Instructions
          <textarea
            className="input"
            maxLength={8000}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
          />
        </label>
        <label className="field">
          Destination URL (optional)
          <input
            className="input"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <label className="field">
          Maximum total reward issuance (optional)
          <input
            className="input"
            type="number"
            min={1}
            max={1000000000}
            step={1}
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
          />
        </label>
        <label className="field">
          Maximum participants (optional)
          <input
            className="input"
            type="number"
            min={1}
            max={100000}
            step={1}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
        <label className="field">
          End date and time (optional, your local time)
          <input
            className="input"
            type="datetime-local"
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
      </div>
      {rules.map((r, i) => (
        <fieldset className="campaign-rule" key={i}>
          <legend>Requirement {i + 1}</legend>
          <label className="field">
            Requirement title
            <input
              className="input"
              required
              minLength={3}
              maxLength={160}
              value={r.title}
              onChange={(e) => update(i, { title: e.target.value })}
            />
          </label>
          <div className="campaign-form-grid">
            <label className="field">
              Verification template
              <select
                className="input"
                value={r.type}
                onChange={(e) => {
                  const type = e.target.value;
                  update(i, {
                    type,
                    config:
                      type === "subscription_purchase"
                        ? {
                            plan_rewards: {
                              starter: 20,
                              basic: 30,
                              pro: 40,
                              business: 45,
                              elite: 50,
                            },
                          }
                        : type === "referral_milestone"
                          ? { target: 5 }
                          : type === "internal_chat"
                            ? {}
                            : { proof_fields: ["x_post_url", "x_username"] },
                    ...(type === "subscription_purchase" ? { reward: 50 } : {}),
                  });
                }}
              >
                {[
                  "custom_manual",
                  "social_submission",
                  "subscription_purchase",
                  "referral_milestone",
                  "internal_chat",
                ].map((type) => (
                  <option key={type} value={type}>
                    {label(type)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Maximum reward (whole diamonds)
              <input
                className="input"
                type="number"
                min={1}
                max={1000000000}
                required
                value={r.reward}
                onChange={(e) => update(i, { reward: Number(e.target.value) })}
              />
            </label>
          </div>
          {r.type === "subscription_purchase" && (
            <div className="campaign-form-grid">
              {["starter", "basic", "pro", "business", "elite"].map((plan) => (
                <label className="field" key={plan}>
                  {label(plan)} tier reward
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={r.reward}
                    required
                    value={r.config.plan_rewards?.[plan] ?? 1}
                    onChange={(e) =>
                      update(i, {
                        config: {
                          ...r.config,
                          plan_rewards: {
                            ...r.config.plan_rewards,
                            [plan]: Number(e.target.value),
                          },
                        },
                      })
                    }
                  />
                </label>
              ))}
            </div>
          )}
          {r.type === "referral_milestone" && (
            <label className="field">
              Verified referral target
              <input
                className="input"
                type="number"
                required
                min={1}
                max={1000}
                value={r.config.target ?? 5}
                onChange={(e) =>
                  update(i, { config: { target: Number(e.target.value) } })
                }
              />
            </label>
          )}
          {["social_submission", "custom_manual"].includes(r.type) && (
            <>
              <p className="help">
                Choose required proof. All external actions require manual team
                review.
              </p>
              <div className="admin-actions">
                {[
                  "public_url",
                  "x_post_url",
                  "x_username",
                  "response",
                  "confirmation",
                ].map((field) => (
                  <label key={field} className="campaign-check">
                    <input
                      type="checkbox"
                      checked={r.config.proof_fields?.includes(field) ?? false}
                      onChange={(e) =>
                        update(i, {
                          config: {
                            ...r.config,
                            proof_fields: e.target.checked
                              ? [...(r.config.proof_fields ?? []), field]
                              : (r.config.proof_fields ?? []).filter(
                                  (f) => f !== field,
                                ),
                          },
                        })
                      }
                    />
                    {label(field)}
                  </label>
                ))}
              </div>
              <label className="field">
                Proof instructions
                <textarea
                  className="input"
                  maxLength={8000}
                  value={r.config.instructions ?? ""}
                  onChange={(e) =>
                    update(i, {
                      config: { ...r.config, instructions: e.target.value },
                    })
                  }
                />
              </label>
            </>
          )}
          {rules.length > 1 && (
            <button
              type="button"
              className="btn"
              onClick={() => setRules(rules.filter((_, n) => n !== i))}
            >
              Remove requirement
            </button>
          )}
        </fieldset>
      ))}
      <p>Maximum participant reward: {values.max_per_user} ◆</p>
      {preview && (
        <section className="notice">
          <h4>{title}</h4>
          <p>{description}</p>
          <p>
            {audience === "everyone" ? "Everyone" : "Subscribers only"} · Up to{" "}
            {values.max_per_user} ◆
          </p>
          <ul>
            {rules.map((r, i) => (
              <li key={i}>
                {r.title}: up to {r.reward} ◆ · {label(r.type)}
              </li>
            ))}
          </ul>
          <p>
            {end
              ? `Ends ${new Date(end).toLocaleString()}`
              : "No end date; manually closed by admin."}
          </p>
        </section>
      )}
      <div className="admin-actions">
        {kind === "quest" && (
          <button
            className="btn"
            type="button"
            disabled={rules.length >= 20}
            onClick={() => setRules([...rules, rule()])}
          >
            Add requirement
          </button>
        )}
        <button
          className="btn"
          type="button"
          onClick={() => setPreview(!preview)}
        >
          Preview
        </button>
        <button className="btn" type="button" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn btn-primary" disabled={busy}>
          Save as Draft
        </button>
      </div>
      <p className="help">
        Open the saved draft from the campaign list after reviewing it.
        Published financial configurations cannot be edited.
      </p>
    </form>
  );
}
