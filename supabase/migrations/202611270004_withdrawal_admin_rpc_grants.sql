-- These wrappers are called by the verified server-side withdrawal admin route.
-- Their existing service_role grants and in-function authorization stay in effect.
revoke execute on function
  public.admin_retry_withdrawal_payout(uuid, uuid, text),
  public.admin_refund_withdrawal(uuid, uuid, text),
  public.admin_confirm_withdrawal_absent(uuid, uuid, text, text)
from public, anon, authenticated;
