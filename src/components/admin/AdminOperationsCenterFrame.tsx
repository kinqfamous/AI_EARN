'use client';

import { useCallback, useEffect, useRef } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

export function AdminOperationsCenterFrame() {
  const frame = useRef<HTMLIFrameElement>(null);
  const sendSession = useCallback(() => {
    const target = frame.current?.contentWindow;
    if (!target) return;
    target.postMessage({ type: 'aiearn-admin-session', accessToken: getAccessToken() }, window.location.origin);
  }, []);

  useEffect(() => {
    const refreshSession = () => sendSession();
    const timer = window.setInterval(refreshSession, 5 * 60 * 1000);
    window.addEventListener('focus', refreshSession);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshSession);
    };
  }, [sendSession]);

  return <section className="card admin-operations-frame" aria-label="AI EARN Operations Center">
    <iframe
      ref={frame}
      title="AI EARN Operations Center"
      src="/admin-operations-center/index.html"
      onLoad={sendSession}
      referrerPolicy="same-origin"
      style={{ display: 'block', width: '100%', height: 'calc(100vh - 230px)', minHeight: 700, border: 0, borderRadius: 10, background: '#f7f7f5' }}
    />
  </section>;
}
