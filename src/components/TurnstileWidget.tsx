'use client';

import { useEffect, useRef, useState } from 'react';

type TurnstileApi = { render: (container: HTMLElement, options: Record<string, unknown>) => string; reset: (id?: string) => void; remove: (id: string) => void };
declare global { interface Window { turnstile?: TurnstileApi } }
export type TurnstileWidgetStatus = 'loading' | 'ready' | 'verified' | 'expired' | 'error';

let scriptPromise: Promise<void> | null = null;
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve();
  if (!scriptPromise) scriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-turnstile]');
    const script = existing ?? document.createElement('script');
    const cleanup = () => {
      window.clearTimeout(timeout);
      script.removeEventListener('load', loaded);
      script.removeEventListener('error', failed);
    };
    const failed = () => { cleanup(); script.remove(); reject(new Error('Turnstile could not be loaded.')); };
    const loaded = () => { if (!window.turnstile) { failed(); return; } cleanup(); resolve(); };
    const timeout = window.setTimeout(failed, 15_000);
    script.addEventListener('load', loaded, { once: true });
    script.addEventListener('error', failed, { once: true });
    if (!existing) { script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; script.async = true; script.defer = true; script.dataset.turnstile = 'true'; document.head.appendChild(script); }
  }).catch((error) => { scriptPromise = null; throw error; });
  return scriptPromise;
}

export function TurnstileWidget({ onToken, onError, onExpired, onStatus, onRetry, resetKey, disabled = false, action }: { onToken: (token: string) => void; onError: (message: string) => void; onExpired: () => void; onStatus?: (status: TurnstileWidgetStatus) => void; onRetry: () => void; resetKey: number; disabled?: boolean; action?: string }) {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<TurnstileWidgetStatus>('loading');
  const container = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onToken, onError, onExpired, onStatus });
  callbacks.current = { onToken, onError, onExpired, onStatus };

  useEffect(() => {
    let cancelled = false;
    let widgetId: string | undefined;
    let expiryTimer: number | undefined;
    setLoading(true);
    setStatus('loading');
    callbacks.current.onStatus?.('loading');
    const fail = (message: string) => {
      if (cancelled) return;
      window.clearTimeout(expiryTimer);
      setLoading(false);
      setStatus('error'); callbacks.current.onStatus?.('error'); callbacks.current.onError(message);
    };
    const expire = () => {
      if (cancelled) return;
      window.clearTimeout(expiryTimer);
      setStatus('expired'); callbacks.current.onStatus?.('expired'); callbacks.current.onExpired();
    };
    const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim();
    if (!siteKey) { fail('Security verification is not configured. Please try again later.'); return; }
    void loadTurnstile().then(() => {
      if (cancelled || !container.current || !window.turnstile) return;
      setStatus('ready'); callbacks.current.onStatus?.('ready');
      widgetId = window.turnstile.render(container.current, {
        sitekey: siteKey,
        ...(action ? { action } : {}),
        // Cloudflare's standard horizontal widget is 300 × 65px.
        size: 'normal',
        callback: (token: string) => {
          if (cancelled) return;
          window.clearTimeout(expiryTimer);
          setStatus('verified'); callbacks.current.onStatus?.('verified'); callbacks.current.onToken(token);
          // Leave 30 seconds for SDK initialization and transit to Supabase.
          expiryTimer = window.setTimeout(expire, 270_000);
        },
        'expired-callback': expire,
        'timeout-callback': expire,
        'error-callback': (errorCode: unknown) => {
          if (cancelled) return true;
          const safeErrorCode = (typeof errorCode === 'string' || typeof errorCode === 'number') && /^[a-zA-Z0-9_-]{1,32}$/.test(String(errorCode)) ? String(errorCode) : 'unknown';
          console.warn('[turnstile-diagnostic]', { event: 'widget_error', errorCode: safeErrorCode });
          fail('Security verification failed. Check your connection and retry the security check.'); return true;
        },
        // The form owns expiry/reset so only one refresh happens per expiry.
        'refresh-expired': 'manual', 'refresh-timeout': 'manual', 'response-field': false,
      });
      setLoading(false);
    }).catch(() => fail('Security verification could not load. Check your connection and retry the security check.'));
    return () => {
      cancelled = true;
      window.clearTimeout(expiryTimer);
      if (widgetId !== undefined && window.turnstile) window.turnstile.remove(widgetId);
    };
  }, [resetKey, action]);

  return <div className="field turnstile-field"><label id="turnstile-label">Security verification</label>{loading && <small role="status">Loading security verification…</small>}<div id="turnstile-widget" className="turnstile-widget" ref={container} tabIndex={-1} aria-labelledby="turnstile-label" aria-live="polite"/>{(status === 'error' || status === 'expired') && <button type="button" className="subtle-link turnstile-retry" disabled={disabled} onClick={onRetry}>Retry security check</button>}</div>;
}
