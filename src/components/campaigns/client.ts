import { getAccessToken } from "@/lib/supabase/auth";
export type Requirement = {
  id: string;
  title: string;
  type: string;
  reward: number;
  config: {
    proof_fields?: string[];
    plan_rewards?: Record<string, number>;
    target?: number;
    instructions?: string;
    disclosure?: boolean;
  };
};
export type Entitlement = { id: string; amount: number; claimed: boolean };
export type Submission = {
  id: string;
  campaign_id: string;
  requirement_id: string;
  user_id: string;
  proof: Record<string, string>;
  status: string;
  reason: string | null;
  submitted_at: string;
  title?: string;
  instructions?: string;
  ends_at?: string;
  reward?: number;
  config?: Requirement["config"];
};
export type Pricing = {
  id: number;
  enabled: boolean;
  fee_bps: number;
  minimum_reward?: number;
  moderator_reviews?: boolean;
  packages: Array<{
    id: string;
    name: string;
    reward: number;
    requirements: string;
    enabled: boolean;
  }>;
  allowed_types: string[];
  durations: number[];
  min_participants: number;
  max_participants: number;
  max_funding: number;
  platform_user_id?: string | null;
  policy_authorization?: string | null;
};
export type Campaign = {
  id: string;
  kind: "task" | "quest" | "community";
  quest_number: number | null;
  title: string;
  description: string;
  instructions: string;
  destination_url: string | null;
  category: string;
  audience: string;
  status: string;
  display_status: string;
  max_per_user: number;
  budget: number | null;
  max_participants: number | null;
  ends_at: string | null;
  first_opened_at: string | null;
  hidden: boolean;
  archived: boolean;
  deleted_at: string | null;
  creator_name: string;
  requirements: Requirement[];
  participation: { reserved_until: string | null } | null;
  progress: Array<{ requirement_id: string; current_value: number }>;
  submissions: Submission[];
  entitlements: Entitlement[];
  funding: null | {
    total: number;
    fee: number;
    budget: number;
    quantity: number;
    reward: number;
    escrow: number;
    paid: number;
    refunded: number;
    funded_at: string | null;
    activated_at: string | null;
    fee_refunded: number;
    duration_hours: number;
  };
  reserved_slots: number;
  approved_completions: number;
};
export type Snapshot = {
  campaigns: Campaign[];
  hasMore: boolean;
  serverTime: string;
  pricing: Pricing;
  reviews: Submission[];
  refunds: Array<{ campaign_id: string; reason: string }>;
  counts: Record<string, number>;
  analytics: Record<string, number>;
  participants: unknown[];
  claimRecords: unknown[];
  submissionRecords: unknown[];
  transferRecords: unknown[];
  audit: unknown[];
};
export async function campaignApi(path: string, body?: object, token = getAccessToken()) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    // Bound listing reads only; mutation retry/recovery behavior stays unchanged.
    ...(!body ? { signal: AbortSignal.timeout(15000) } : {}),
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const safeMessages: Record<string, string> = {
      AUTH_REQUIRED: "Your session expired. Sign in again, then refresh status before retrying.",
      MFA_REQUIRED: "A fresh primary administrator authenticator verification is required.",
      FRESH_MFA_REQUIRED: "Your authenticator verification expired. Complete a fresh verification, then retry.",
      PRIMARY_ADMIN_REQUIRED: "Only the configured primary administrator can manage community funding.",
      ACCOUNT_RESTRICTED: "This account is restricted from financial administration.",
      TREASURY_NOT_CONFIGURED: "Configure a separate platform treasury account before enabling new community funding.",
      SEPARATE_TREASURY_REQUIRED: "Choose a treasury account that is not assigned to an administrator or staff member.",
      TREASURY_ACCOUNT_NOT_FOUND: "The configured platform treasury account does not exist. Choose an existing, separate platform account.",
      CAMPAIGN_DEPENDENCY_MISSING: "A required Community Tasks or treasury database component is unavailable. Verify the deployed migration and API versions before retrying.",
    };
    throw new Error(safeMessages[String(data.code)] || data.message || data.code || "Request failed");
  }
  return data;
}
export const label = (value: string) => value.replaceAll("_", " ");
export function campaignName(c: Campaign) {
  return c.kind === "quest"
    ? `Quest ${String(c.quest_number).padStart(3, "0")} · ${c.title.replace(/^Quest \d+\s*[—–-]?\s*/, "")}`
    : c.title;
}
export function deadline(value: string | null, serverTime?: string) {
  if (!value) return "No end date";
  const ms =
    Date.parse(value) - Date.parse(serverTime ?? new Date().toISOString());
  if (ms <= 0) return "Expired";
  return `${Math.floor(ms / 3600000)}h ${Math.ceil((ms % 3600000) / 60000)}m remaining · ${new Date(value).toLocaleString()}`;
}
