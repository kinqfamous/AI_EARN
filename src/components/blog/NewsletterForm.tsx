'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Mail } from 'lucide-react';
import { TurnstileWidget } from '@/components/TurnstileWidget';
import { getAccessToken, initializeAuthSession, subscribeAuthState, type SupabaseSession } from '@/lib/supabase/auth';
import styles from './newsletter.module.css';

export function NewsletterForm({ source }: { source: 'home' | 'blog' | 'article' }) {
  const [email, setEmail] = useState('');
  const [account, setAccount] = useState<{ email: string; subscribed: boolean } | null>(null);
  const [consent, setConsent] = useState(false);
  const [captcha, setCaptcha] = useState('');
  const [captchaShown, setCaptchaShown] = useState(false);
  const [captchaReset, setCaptchaReset] = useState(0);
  const [busy, setBusy] = useState(false);
  const requestInFlight = useRef(false);
  const sessionOwner = useRef('');
  const [feedback, setFeedback] = useState('');
  const [problem, setProblem] = useState('');
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    let active = true;
    const update = (session: SupabaseSession | null) => {
      const user = session ? session.user.id + ':' + (session.user.email ?? '') : '';
      if (!active || sessionOwner.current === user) return;
      sessionOwner.current = user;
      setAccount(null); setFeedback(''); setProblem(''); setSubmitted(false);
      if (!session?.user.email_confirmed_at || !session.user.email) return;
      setAccount({ email: session.user.email, subscribed: false });
      setCaptchaShown(false);
      void fetch('/api/newsletter', { cache: 'no-store', headers: { Authorization: `Bearer ${session.access_token}` } })
        .then(async response => {
          if (!response.ok) return;
          const data = await response.json() as { email?: string; topics?: string[] };
          if (active && sessionOwner.current === user && data.email) setAccount({ email: data.email, subscribed: data.topics?.includes('blog') === true });
        }).catch(() => undefined);
    };
    const unsubscribe = subscribeAuthState(update);
    void initializeAuthSession().then(update).catch(() => undefined);
    return () => { active = false; unsubscribe(); };
  }, []);

  const refreshCaptcha = () => { setCaptcha(''); setCaptchaReset(key => key + 1); };
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (requestInFlight.current || !consent) return;
    setProblem(''); setFeedback('');
    if (!account && !captcha) { setCaptchaShown(true); return; }
    requestInFlight.current = true; setBusy(true);
    const owner = sessionOwner.current;
    const token = account ? getAccessToken() : null;
    try {
      const response = await fetch('/api/newsletter', {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ email: account?.email ?? email, consent, source, captchaToken: captcha,
          website: new FormData(event.currentTarget).get('newsletter-website') }),
      });
      if (response.status === 429) throw new Error('Too many attempts. Please try again later.');
      if (response.status === 409) throw new Error('This address is suppressed from marketing delivery.');
      if (!response.ok) throw new Error('Subscription could not be completed. Try again.');
      if (sessionOwner.current !== owner) return;
      if (account) setAccount({ ...account, subscribed: true });
      else setFeedback('Check your inbox for a link to confirm your subscription.');
      setSubmitted(true); setCaptchaShown(false); setConsent(false);
    } catch (error) {
      if (sessionOwner.current !== owner) return;
      setProblem(error instanceof Error ? error.message : 'Subscription could not be completed.');
      if (!account) refreshCaptcha();
    } finally { requestInFlight.current = false; setBusy(false); }
  }

  return <section className={styles.newsletter} aria-labelledby={`newsletter-title-${source}`}>
    <div className={styles.intro}>
      <div className={styles.icon}><Mail size={20} aria-hidden="true"/></div>
      <div><h2 id={`newsletter-title-${source}`}>Stay updated with AI EARN</h2>
        <p>Get useful AI prompts, educational articles, product updates and exclusive offers delivered directly to your inbox.</p></div>
    </div>
    {account?.subscribed ? <p role="status" className={styles.status}>You’re subscribed as <strong>{account.email}</strong>. <Link href="/settings">Manage email preferences</Link></p>
      : submitted ? <p role="status" className={styles.status}>{feedback}</p>
      : <form onSubmit={submit} className={styles.form}>
        <label htmlFor={`newsletter-email-${source}`}>Email address</label>
        <div className={styles.field}>
          <input id={`newsletter-email-${source}`} type="email" name="email" autoComplete="email" placeholder="you@example.com"
            maxLength={254} value={account?.email ?? email} onChange={event => setEmail(event.target.value)}
            readOnly={Boolean(account)} required/>
          <button type="submit" disabled={busy || (captchaShown && !captcha)}>{busy ? 'Subscribing…' : 'Subscribe to Newsletter'}</button>
        </div>
        <label className={styles.consent}><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} required/>
          <span>By subscribing, you agree to receive marketing emails from AI EARN. You can unsubscribe at any time. <Link href="/privacy-policy">Privacy Policy</Link></span>
        </label>
        <input className={styles.trap} name="newsletter-website" autoComplete="off" aria-hidden="true" tabIndex={-1}/>
        {captchaShown && <TurnstileWidget action="newsletter_subscribe" onToken={setCaptcha} onError={setProblem} onExpired={() => setCaptcha('')}
          onRetry={refreshCaptcha} resetKey={captchaReset} disabled={busy}/>}
        {problem && <p role="alert" className={styles.error}>{problem}</p>}
      </form>}
  </section>;
}
