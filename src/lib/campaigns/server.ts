import "server-only";
import { monitorFraudAttempt } from '@/lib/fraud/automatic';
import { isAllowedMutationOrigin } from "@/lib/security/request-origin";
import {
  adminRpc,
  adminSessionRpc,
  type ManagementContext,
  getFinancialOperationBlockResponse,
  getManagementContext,
  getVerifiedSession,
  noStoreHeaders,
} from "@/lib/admin/auth";
import {
  commandSchema,
  communitySchema,
  definitionSchema,
  pricingSchema,
  proofSchema,
} from "./validation";
import { hasFreshTreasuryMfa } from "@/lib/platform-wallet/validation";
const financialActions = new Set([
  "pricing",
  "fee_refund",
  "approve_campaign",
  "reject_campaign",
  "refund",
]);
export const headers = noStoreHeaders();
function sameProof(left: unknown, right: unknown) {
  if (!left || typeof left !== "object" || Array.isArray(left) || !right || typeof right !== "object" || Array.isArray(right)) return false;
  const canonical = (value: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))));
  return canonical(left as Record<string, unknown>) === canonical(right as Record<string, unknown>);
}
const userActions = new Set([
  "community_quote",
  "fund",
  "join",
  "refresh",
  "submit",
  "claim",
  "cancel",
  "appeal",
  "resubmit",
]);
const staffActions = new Set([
  "create_task",
  "create_quest",
  "edit",
  "open",
  "close",
  "hide",
  "unhide",
  "archive",
  "restore",
  "delete",
  "approve_campaign",
  "reject_campaign",
  "pause",
  "refund",
  "fee_refund",
  "review",
  "pricing",
  "seed_quest001",
  "legacy_hide",
  "legacy_unhide",
  "legacy_archive",
  "legacy_restore",
  "legacy_delete",
]);
export async function campaignGet(request: Request, admin = false) {
  try {
    const session = await getVerifiedSession(request);
    if (!session)
      return Response.json({ code: "AUTH_REQUIRED" }, { status: 401, headers });
    if (admin && !(await getManagementContext(request)))
      return Response.json(
        { code: "STAFF_REQUIRED" },
        { status: 403, headers },
      );
    const url = new URL(request.url),
      scope = admin ? "admin" : (url.searchParams.get("scope") ?? "public"),
      id = url.searchParams.get("id"),
      page = Number(url.searchParams.get("page") ?? 0),
      kind = url.searchParams.get("kind"),
      filter = url.searchParams.get("filter") ?? "all";
    if (
      !Number.isSafeInteger(page) ||
      page < 0 ||
      page > 10000 ||
      (id && !/^[0-9a-f-]{36}$/i.test(id)) ||
      !["public", "created", "participations", "claims", "admin"].includes(
        scope,
      ) ||
      (!admin && scope === "admin") ||
      (kind && !["task", "quest", "community", "official"].includes(kind)) ||
      ![
        "all",
        "draft",
        "pending_review",
        "open",
        "closed",
        "rejected",
        "hidden",
        "archived",
        "deleted",
      ].includes(filter)
    )
      return Response.json({ code: "INVALID_QUERY" }, { status: 400, headers });
    return Response.json(
      await adminRpc("earning_snapshot", {
        p_actor: session.userId,
        p_scope: scope,
        p_id: id,
        p_page: page,
        p_kind: kind,
        p_filter: filter,
      }),
      { headers },
    );
  } catch {
    return Response.json(
      {
        code: "CAMPAIGNS_UNAVAILABLE",
        message: "Campaigns are unavailable. Refresh to retry.",
      },
      { status: 503, headers },
    );
  }
}
export async function campaignPost(request: Request, admin = false) {
  let actionForError = "";
  try {
    const session = await getVerifiedSession(request);
    if (!session)
      return Response.json({ code: "AUTH_REQUIRED" }, { status: 401, headers });
    if (!isAllowedMutationOrigin(request))
      return Response.json(
        { code: "ORIGIN_NOT_ALLOWED" },
        { status: 403, headers },
      );
    const raw = await request.text();
    if (raw.length > 50000)
      return Response.json(
        { code: "REQUEST_TOO_LARGE" },
        { status: 413, headers },
      );
    const parsed = commandSchema.safeParse(JSON.parse(raw));
    if (!parsed.success)
      return Response.json(
        { code: "INVALID_COMMAND" },
        { status: 400, headers },
      );
    const { action, id, values } = parsed.data;
    actionForError = action;
    if (!(admin ? staffActions : userActions).has(action))
      return Response.json(
        { code: "ACTION_NOT_ALLOWED" },
        { status: 403, headers },
      );
    let staff: ManagementContext | null = null;
    if (admin) {
      staff = await getManagementContext(request);
      if (
        !staff ||
        (staff.role !== "super_admin" && !["review", "pause"].includes(action))
      )
        return Response.json(
          { code: "STAFF_PERMISSION_REQUIRED" },
          { status: 403, headers },
        );
      if (!staff.aal2)
        return Response.json(
          {
            code: "MFA_REQUIRED",
            message: "Verify your admin authenticator to continue.",
          },
          { status: 403, headers },
        );
    }
    if (
      financialActions.has(action) &&
      (!staff ||
        staff.role !== "super_admin" ||
        !hasFreshTreasuryMfa(staff.bearer))
    )
      return Response.json(
        {
          code: "MFA_REQUIRED",
          message:
            "Verify a fresh primary administrator authenticator code to continue.",
        },
        { status: 403, headers },
      );
    const block = await getFinancialOperationBlockResponse(session.userId);
    if (block) return block;
    let validated: Record<string, unknown> = values;
    let submittedProof: ReturnType<typeof proofSchema.parse> | undefined;
    if (["create_task", "create_quest", "edit"].includes(action))
      validated = definitionSchema.parse(values);
    if (action === "community_quote") validated = communitySchema.parse(values);
    if (action === "pricing") {
      validated = pricingSchema.parse(values);
      if (validated.enabled === true && !validated.platform_user_id) {
        return Response.json(
          {
            code: "TREASURY_NOT_CONFIGURED",
            message: "Configure a separate platform treasury account before enabling new community funding.",
          },
          { status: 409, headers },
        );
      }
    }
    if (action === "submit") {
      if (
        typeof values.requirement_id !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(values.requirement_id)
      )
        throw new Error("Invalid requirement");
      submittedProof = proofSchema.parse(values.proof);
      validated = { requirement_id: values.requirement_id, proof: submittedProof };
    }
    if (
      action === "fee_refund" &&
      (!Number.isSafeInteger(values.amount) ||
        Number(values.amount) <= 0 ||
        typeof values.operation_id !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(values.operation_id))
    )
      throw new Error("Invalid refund");
    let result;
    if (action === "seed_quest001")
      result = await adminRpc("earning_seed_quest", {
        p_actor: session.userId,
      });
    else if (action.startsWith("legacy_"))
      result = await adminRpc("earning_legacy_lifecycle", {
        p_actor: session.userId,
        p_action: action.slice(7),
      });
    else if (financialActions.has(action) && staff)
      result = await adminSessionRpc(staff, "earning_financial_command", {
        p_action: action,
        p_id: id ?? null,
        p_values: validated,
      });
    else {
      try {
        result = await adminRpc("earning_command", {
          p_actor: session.userId,
          p_action: action,
          p_id: id ?? null,
          p_values: validated,
        });
      } catch (error) {
        if (!admin && id && action === "submit" && submittedProof && (error as { databaseCode?: string } | null)?.databaseCode === "23505") {
          // The insert may have committed while its response was lost. Return only
          // the caller's own matching submission; a different proof still conflicts.
          let priorRequirementExists = false;
          try {
            const snapshot = await adminRpc<{ campaigns?: Array<{ submissions?: Array<{ id: string; requirement_id: string; proof: Record<string, unknown> }> }> }>("earning_snapshot", {
              p_actor: session.userId, p_scope: "public", p_id: id, p_page: 0, p_kind: null, p_filter: "all",
            });
            const previous = snapshot.campaigns?.[0]?.submissions ?? [];
            priorRequirementExists = previous.some((submission) => submission.requirement_id === values.requirement_id);
            const prior = previous.find((submission) =>
              submission.requirement_id === values.requirement_id && sameProof(submission.proof, submittedProof),
            );
            if (prior) {
              result = { saved: true, campaign_id: id, submission: prior, idempotent: true };
            }
          } catch {
            // Preserve the original conflict if status cannot be confirmed.
          }
          if (result) {
            // Continue to the common success response below.
          } else if (priorRequirementExists) {
            throw new Error("Participation already submitted");
          } else {
            if (submittedProof.public_url || submittedProof.x_post_url) {
              await monitorFraudAttempt(session.userId, {
                type: "task_proof", ref: id, publicUrl: submittedProof.public_url, xPostUrl: submittedProof.x_post_url,
              });
            }
            throw error;
          }
        } else {
        if (!admin && id && (error as { databaseCode?: string } | null)?.databaseCode === "23505" && submittedProof
          && (submittedProof.public_url || submittedProof.x_post_url)) {
          await monitorFraudAttempt(session.userId, {
            type: "task_proof", ref: id, publicUrl: submittedProof.public_url, xPostUrl: submittedProof.x_post_url,
          });
        }
        if (!admin && id && action === "claim" && error instanceof Error && error.message === "Entitlement not found") {
          await monitorFraudAttempt(session.userId, { type: "foreign_entitlement", ref: id });
        }
        throw error;
        }
      }
    }
    return Response.json({ result }, { headers });
  } catch (cause) {
    if (cause instanceof SyntaxError || (cause && typeof cause === "object" && "issues" in cause)) {
      const issues = (cause as { issues?: Array<{ path?: unknown[] }> }).issues ?? [];
      const paths = issues.map((issue) => (issue.path ?? []).map(String).join("."));
      const proofMessage = paths.some((path) => path.endsWith("x_post_url"))
        ? "Enter a public X post link, such as https://x.com/username/status/123456. Copied links with tracking text are supported."
        : paths.some((path) => path.endsWith("x_username"))
          ? "Enter a valid X username. You may include the leading @."
          : paths.some((path) => path.endsWith("public_url"))
            ? "Enter a valid public HTTPS link for your proof."
            : paths.some((path) => path.endsWith("response"))
              ? "Enter a written response of up to 2,000 characters."
              : "Check the task's required proof fields and try again.";
      return Response.json(
        {
          code: "INVALID_INPUT",
          message: actionForError === "submit"
            ? proofMessage
            : "Check the required fields, proof format, dates and whole diamond amounts.",
        },
        { status: 400, headers },
      );
    }
    const message = cause instanceof Error ? cause.message : "";
    const databaseCode = cause && typeof cause === "object" && "databaseCode" in cause
      ? String((cause as { databaseCode?: unknown }).databaseCode ?? "")
      : "";
    if (message === "Separate institutional treasury required")
      return Response.json(
        {
          code: "SEPARATE_TREASURY_REQUIRED",
          message: "Choose a treasury account that is not assigned to an administrator or staff member.",
        },
        { status: 409, headers },
      );
    if (actionForError === "pricing" && databaseCode === "23503")
      return Response.json(
        {
          code: "TREASURY_ACCOUNT_NOT_FOUND",
          message: "The configured platform treasury account does not exist. Choose an existing, separate platform account.",
        },
        { status: 409, headers },
      );
    if (["PRIMARY_ADMIN_REQUIRED", "ACCOUNT_RESTRICTED", "MFA_REQUIRED", "FRESH_MFA_REQUIRED", "AUTH_REQUIRED"].includes(message) || (financialActions.has(actionForError) && databaseCode === "42501"))
      return Response.json(
        {
          code: message === "FRESH_MFA_REQUIRED" || databaseCode === "42501" ? "FRESH_MFA_REQUIRED" : message,
          message: message === "ACCOUNT_RESTRICTED"
            ? "This account is restricted from financial administration."
            : message === "PRIMARY_ADMIN_REQUIRED"
              ? "Use the configured primary administrator account to manage community funding."
              : "Your primary administrator session needs a fresh authenticator verification.",
        },
        { status: 403, headers },
      );
    if (["PGRST202", "PGRST203", "42883", "42P01"].includes(databaseCode))
      return Response.json(
        {
          code: "CAMPAIGN_DEPENDENCY_MISSING",
          message: "A required Community Tasks or treasury database component is unavailable. Verify the deployed migration and API versions before retrying.",
        },
        { status: 503, headers },
      );
    // Only expose expected application errors, never raw database/schema details.
    const expected =
      /^(Campaign (closed or participant ineligible|not found|cannot reopen|budget exhausted)|Participant reward cap exceeded|Insufficient (available diamonds|escrow|platform funds)|All reward slots are reserved|Slot reservation expired|Join campaign first|Participation already submitted|Manual requirement not found|Invalid proof|Community funding is not enabled|Category requires authorization|Package unavailable|Funding limit exceeded|Quote expired|Pricing changed; request a new quote|Creator cannot (participate|approve own campaign)|Self review prohibited|Review already final|Unresolved submissions block refund|Reserved slots block refund|Close campaign before refund|Fee refund exceeds fee|Quest 001 already exists|Quest numbering has already begun|Required proof missing|Invalid (public URL|X post URL|X username)|Choose a community title without official impersonation|Only unpublished drafts can be edited|Participant cap must equal requirement reward maxima|Resubmission not allowed|Explain dispute|Treasury reserved obligations do not reconcile)$/;
    return Response.json(
      {
        code: "CAMPAIGN_ACTION_FAILED",
        message: expected.test(message)
          ? message
          : /duplicate key|unique constraint/i.test(message)
            ? "This participation, evidence or reward was already recorded."
            : "The action was not confirmed. Refresh its status before retrying.",
      },
      { status: 409, headers },
    );
  }
}
