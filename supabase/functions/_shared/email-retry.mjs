export function retryDelaySeconds(attempts) {
  return Math.min(3600, 30 * (2 ** Math.min(Number(attempts), 7)));
}

export function isPermanentEmailFailure(attempts, error) {
  const message = error instanceof Error ? error.message : '';
  // Recipient/template validation cannot recover by sending the same message.
  // Rate limits, timeouts, 5xx and provider configuration failures remain bounded retries.
  return Number(attempts) >= 8 || /^(RESEND_(400|404|405|413|422)|TEMPLATE_VERSION_NOT_FOUND|INVALID_TEMPLATE_VARIABLE:|MARKETING_UNSUBSCRIBE_LINK_MISSING)/.test(message);
}
