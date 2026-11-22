'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { getAuthIssuedAt, initializeAuthSession, subscribeAuthState, verifyAuthSession, type SupabaseSession } from '@/lib/supabase/auth';
import { isAuthSessionFresh } from '@/lib/supabase/auth-navigation';

type AuthStatus = 'checking' | 'signed-out' | 'signed-in';

export function HomeAuthLink({ href, className, children, authenticatedLabel = 'Continue to AI EARN' }: {
  href: '/login' | '/register';
  className: string;
  children: ReactNode;
  authenticatedLabel?: ReactNode;
}) {
  const [status, setStatus] = useState<AuthStatus>('checking');

  useEffect(() => {
    let active = true;
    const update = async (session: SupabaseSession | null) => {
      if (!active) return;
      if (!session?.user?.id || !isAuthSessionFresh(getAuthIssuedAt())) { setStatus('signed-out'); return; }
      setStatus('checking');
      const verified = await verifyAuthSession().catch(() => session);
      if (active) setStatus(verified?.user?.id && isAuthSessionFresh(getAuthIssuedAt()) ? 'signed-in' : 'signed-out');
    };
    const unsubscribe = subscribeAuthState((session, event) => {
      if (event === 'SIGNED_OUT') setStatus('signed-out');
      else if (session) void update(session);
    });
    void initializeAuthSession().then(update).catch(() => {
      if (active) setStatus('signed-out');
    });
    return () => { active = false; unsubscribe(); };
  }, []);

  if (status === 'checking') {
    return <span className={className} aria-busy="true">Checking account…</span>;
  }

  return <Link href={status === 'signed-in' ? '/dashboard' : href} className={className}>
    {status === 'signed-in' ? authenticatedLabel : children}
  </Link>;
}
