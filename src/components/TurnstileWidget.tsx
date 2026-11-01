'use client';

import { useEffect, useRef, useState } from 'react';

type TurnstileApi = { render: (container: HTMLElement, options: Record<string, unknown>) => string; reset: (id?: string) => void; remove: (id: string) => void };
declare global { interface Window { turnstile?: TurnstileApi } }
export type TurnstileWidgetStatus = 'loading' | 'ready' | 'verified' | 'expired' | 'error';

let scriptPromise: Promise<void> | null = null;
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve();
  if (!scriptPromise) scriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-turnstile]');
    const script = existing ?? document.createElement('script');
    const loaded = () => resolve();
    script.addEventListener('load', loaded, { once: true });
    script.addEventListener('error', () => reject(new Error('Turnstile could not be loaded.')), { once: true });
    if (!existing) { script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; script.async = true; script.defer = true; script.dataset.turnstile = 'true'; document.head.appendChild(script); }
  });
  return scriptPromise;
}

export function TurnstileWidget({ onToken, onError, onExpired, onStatus, resetKey }: { onToken: (token: string) => void; onError: (message: string) => void; onExpired: () => void; onStatus?: (status: TurnstileWidgetStatus) => void; resetKey: number }) {
  const [ready, setReady] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string>();
  const callbacks = useRef({ onToken, onError, onExpired, onStatus });
  callbacks.current = { onToken, onError, onExpired, onStatus };

  useEffect(() => {
    let cancelled = false;
    callbacks.current.onStatus?.('loading');
    if (!process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY) { callbacks.current.onStatus?.('error'); callbacks.current.onError('Security verification is not configured. Please try again later.'); return; }
    void loadTurnstile().then(() => {
      if (cancelled || !container.current || !window.turnstile) return;
      widgetId.current = window.turnstile.render(container.current, {
        sitekey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
        callback: (token: string) => { callbacks.current.onStatus?.('verified'); callbacks.current.onToken(token); },
        'expired-callback': () => { callbacks.current.onStatus?.('expired'); callbacks.current.onExpired(); },
        'error-callback': (errorCode: unknown) => {
          const safeErrorCode = (typeof errorCode === 'string' || typeof errorCode === 'number') && /^[a-zA-Z0-9_-]{1,32}$/.test(String(errorCode)) ? String(errorCode) : 'unknown';
          console.warn('[turnstile-diagnostic]', { event: 'widget_error', errorCode: safeErrorCode });
          callbacks.current.onStatus?.('error'); callbacks.current.onError('Verification failed to load. Please retry.'); return true;
        },
        'refresh-expired': 'auto', 'response-field': false,
      });
      setReady(true);
      callbacks.current.onStatus?.('ready');
    }).catch(() => { callbacks.current.onStatus?.('error'); callbacks.current.onError('Security verification could not load. Check your connection and retry.'); });
    return () => { cancelled = true; if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current); widgetId.current = undefined; };
  }, []);

  useEffect(() => { if (widgetId.current) { window.turnstile?.reset(widgetId.current); callbacks.current.onStatus?.('ready'); } }, [resetKey]);
  return <div className="field turnstile-field"><label id="turnstile-label">Security verification</label>{!ready && <small role="status">Loading security verification…</small>}<div ref={container} aria-labelledby="turnstile-label" aria-live="polite"/></div>;
}
