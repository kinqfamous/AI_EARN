import 'server-only';

export function googleAuthConfig() {
  const privacyPolicyUrl = process.env.GOOGLE_AUTH_PRIVACY_POLICY_URL?.trim();
  const captchaSecret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (process.env.GOOGLE_AUTH_ENABLED !== 'true' || !privacyPolicyUrl || !captchaSecret ||
      !process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim()) return null;
  try {
    const url = new URL(privacyPolicyUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return { privacyPolicyUrl: url.href, captchaSecret };
  } catch {
    return null;
  }
}
