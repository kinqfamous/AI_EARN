'use client';

import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { TurnstileWidget } from '@/components/TurnstileWidget';
import { usernameFormatError } from '@/lib/supabase/registration-validation';
import { CURRENT_TERMS_VERSION } from '@/lib/terms';
import { googleAccountRequest, readGoogleDraft } from '@/lib/supabase/google-auth';

const errors: Record<string, string> = {
  INVALID_USERNAME: 'Choose a valid username.',
  USERNAME_TAKEN: 'This username is already taken. Try another.',
  TERMS_REQUIRED: 'Review and accept the Terms & Conditions and Privacy Policy.',
  CAPTCHA_REQUIRED: 'Complete the security check again to continue.',
  GOOGLE_AUTH_UNAVAILABLE: 'Account setup could not be completed right now. Please try again.',
};

export function GoogleOnboarding({ userId, token, email, privacyPolicyUrl, brand, onTerms, onComplete, onExit }: {
  userId: string; token: string; email: string; privacyPolicyUrl: string; brand: ReactNode;
  onTerms: () => void; onComplete: (referralCode: string, outcome: string) => void; onExit: (message?: 'restricted' | 'failed') => void;
}) {
  const [username, setUsername] = useState('');
  const [referralCode, setReferralCode] = useState(() => readGoogleDraft(userId).referralCode);
  const [accepted, setAccepted] = useState(false);
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaReset, setCaptchaReset] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const validation = usernameFormatError(username);
    if (validation) return setError(validation);
    if (!accepted) return setError(errors.TERMS_REQUIRED);
    if (!captchaToken) return setError(errors.CAPTCHA_REQUIRED);
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await googleAccountRequest(token, {
        username, referralCode, termsVersion: CURRENT_TERMS_VERSION, captchaToken,
      });
      if (result.code === 'READY') return onComplete(referralCode.trim().toUpperCase(), result.referralOutcome || (referralCode.trim() ? 'UNAVAILABLE' : 'NONE'));
      if (result.code === 'AUTH_REQUIRED' || result.code === 'INVALID_GOOGLE_IDENTITY') return onExit('failed');
      if (result.code === 'ACCOUNT_RESTRICTED') return onExit('restricted');
      setError(errors[result.code] ?? errors.GOOGLE_AUTH_UNAVAILABLE);
    } finally {
      setCaptchaToken('');
      setCaptchaReset(value => value + 1);
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <main className="auth-screen"><section className="auth-card auth-register-card">
    <div className="auth-logo">{brand}</div>
    <h1>Complete your profile</h1>
    <form className="form" onSubmit={submit}>
      <div className="field">
        <label htmlFor="google-email">Verified Google email</label>
        <input className="input" id="google-email" type="email" value={email} readOnly/>
      </div>
      <div className="field">
        <label htmlFor="google-username">Username</label>
        <input className="input" id="google-username" autoComplete="username" value={username} maxLength={20}
          aria-describedby="google-username-help" onChange={event => setUsername(event.target.value)} required/>
        <small id="google-username-help" className="field-help">3–20 letters and numbers, with single underscores between words.</small>
      </div>
      <div className="field">
        <label htmlFor="google-referral">Referral code (optional)</label>
        <input className="input" id="google-referral" value={referralCode} maxLength={32}
          autoCapitalize="characters" readOnly={error === 'GOOGLE_AUTH_UNAVAILABLE'} onChange={event => setReferralCode(event.target.value)}/>
      </div>
      <label className="checkrow">
        <input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)}/>
        I agree to the Terms &amp; Conditions and Privacy Policy.
      </label>
      <div className="google-policy-links">
        <button type="button" className="subtle-link" aria-haspopup="dialog" onClick={onTerms}>Terms &amp; Conditions</button>
        <a className="subtle-link" href="/terms-of-service" target="_blank" rel="noopener noreferrer">Terms of Service</a>
        <a className="subtle-link" href={privacyPolicyUrl} target="_blank" rel="noopener noreferrer">Privacy Policy</a>
      </div>
      <TurnstileWidget disabled={busy} resetKey={captchaReset}
        onToken={token => { if (!inFlight.current) setCaptchaToken(token); }}
        onExpired={() => setCaptchaToken('')} onError={message => { setCaptchaToken(''); setError(message); }}
        onRetry={() => { setCaptchaToken(''); setCaptchaReset(value => value + 1); }}/>
      {error && <div className="error" role="alert">{error}</div>}
      <button className="btn btn-primary btn-wide" disabled={busy || !captchaToken} type="submit">
        {busy ? 'Creating your account…' : 'Create account'}
      </button>
      <button className="subtle-link" type="button" disabled={busy} onClick={() => onExit()}>Sign out</button>
    </form>
  </section></main>;
}
