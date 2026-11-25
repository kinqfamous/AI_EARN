import 'server-only';

export function googleAuthConfigStatus() {
  const enabledFlag = process.env.GOOGLE_AUTH_ENABLED?.trim().toLowerCase() === 'true';
  const rawPolicyUrl = process.env.GOOGLE_AUTH_PRIVACY_POLICY_URL?.trim() || '';
  const turnstileSecretConfigured = Boolean(process.env.TURNSTILE_SECRET_KEY?.trim());
  const turnstileSiteKeyConfigured = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim());
  let privacyPolicyUrlValid = false;
  if (rawPolicyUrl) {
    try {
      const url = new URL(rawPolicyUrl);
      privacyPolicyUrlValid = url.protocol === 'https:' && !url.username && !url.password;
    } catch { /* A malformed policy URL leaves Google Auth unavailable. */ }
  }
  const missing = [
    ...(!enabledFlag ? ['GOOGLE_AUTH_ENABLED'] : []),
    ...(!privacyPolicyUrlValid ? ['GOOGLE_AUTH_PRIVACY_POLICY_URL (valid HTTPS URL required)'] : []),
    ...(!turnstileSiteKeyConfigured ? ['NEXT_PUBLIC_TURNSTILE_SITE_KEY'] : []),
    ...(!turnstileSecretConfigured ? ['TURNSTILE_SECRET_KEY'] : []),
  ];
  return {
    enabled: missing.length === 0,
    enabledFlag,
    privacyPolicyUrlConfigured: Boolean(rawPolicyUrl),
    privacyPolicyUrlValid,
    turnstileSiteKeyConfigured,
    turnstileSecretConfigured,
    missing,
  };
}

export function googleAuthConfig() {
  const status = googleAuthConfigStatus();
  if (!status.enabled) return null;
  const privacyPolicyUrl = process.env.GOOGLE_AUTH_PRIVACY_POLICY_URL?.trim();
  const captchaSecret = process.env.TURNSTILE_SECRET_KEY?.trim();
  const url = new URL(privacyPolicyUrl!);
  return { privacyPolicyUrl: url.href, captchaSecret: captchaSecret! };
}
