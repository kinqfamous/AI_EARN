'use client';

import type { Session } from '@supabase/supabase-js';
import { getPostAuthDestination } from './auth-navigation.ts';

export const GOOGLE_CALLBACK_PATH = '/auth/callback/google';
export const GOOGLE_ONBOARDING_PATH = '/auth/onboarding';
const attemptKey = 'aiearn-google-oauth-attempt';
const draftKey = (userId: string) => `aiearn-google-onboarding:${userId}`;
const referralPattern = /^EARN[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
const draftLifetime = 7 * 24 * 60 * 60 * 1000;
const attemptLifetime = 20 * 60 * 1000;
export const GOOGLE_AUTH_ERROR = 'Google sign-in could not be completed. Try again or use email to sign in.';
export const GOOGLE_RESTRICTED_ERROR = 'This AI EARN account is restricted. Contact support if you need help.';

type GoogleAttempt = { entry: '/login' | '/register'; destination: string; referralCode: string; startedAt: number };

export function storeGoogleAttempt(entry: GoogleAttempt['entry'], referralCode: string) {
  sessionStorage.setItem(attemptKey, JSON.stringify({
    entry, destination: getPostAuthDestination(window.location.search),
    referralCode: referralCode.trim().toUpperCase().slice(0, 32), startedAt: Date.now(),
  } satisfies GoogleAttempt));
}

export function takeGoogleAttempt(): GoogleAttempt | null {
  try {
    const raw = sessionStorage.getItem(attemptKey);
    sessionStorage.removeItem(attemptKey);
    if (!raw) return null;
    const attempt = JSON.parse(raw) as GoogleAttempt;
    if (!['/login', '/register'].includes(attempt.entry) || typeof attempt.referralCode !== 'string' ||
        typeof attempt.destination !== 'string' || !Number.isFinite(attempt.startedAt) ||
        Date.now() < attempt.startedAt || Date.now() - attempt.startedAt > attemptLifetime) return null;
    return { ...attempt, destination: getPostAuthDestination(new URLSearchParams({ next: attempt.destination }).toString()) };
  } catch {
    return null;
  }
}

export function googleFailureHref(attempt: GoogleAttempt | null, status: 'cancelled' | 'failed' | 'restricted') {
  const params = new URLSearchParams({ google: status });
  if (attempt?.referralCode && referralPattern.test(attempt.referralCode)) params.set('ref', attempt.referralCode);
  if (attempt?.destination && attempt.destination !== '/dashboard') params.set('next', attempt.destination);
  return `${attempt?.entry ?? '/login'}?${params}`;
}

export function saveGoogleDraft(userId: string, attempt: GoogleAttempt) {
  try {
    const previous = readGoogleDraft(userId);
    localStorage.setItem(draftKey(userId), JSON.stringify({
      referralCode: attempt.referralCode || previous.referralCode,
      destination: attempt.destination,
      expiresAt: Date.now() + draftLifetime,
    }));
  } catch { /* A verified session can still resume onboarding without a draft. */ }
}

export function readGoogleDraft(userId: string) {
  try {
    const raw = localStorage.getItem(draftKey(userId));
    if (raw) {
      const data = JSON.parse(raw);
      if (!Number.isFinite(data.expiresAt) || data.expiresAt < Date.now()) {
        clearGoogleDraft(userId);
        return { referralCode: '', destination: '/dashboard' };
      }
      return {
        referralCode: typeof data.referralCode === 'string' ? data.referralCode : '',
        destination: typeof data.destination === 'string'
          ? getPostAuthDestination(new URLSearchParams({ next: data.destination }).toString()) : '/dashboard',
      };
    }
  } catch { /* An unavailable draft should not block account setup. */ }
  return { referralCode: '', destination: '/dashboard' };
}

export function clearGoogleDraft(userId: string) {
  try { localStorage.removeItem(draftKey(userId)); } catch { /* Browser storage can be unavailable. */ }
}

export function needsGoogleAccountCheck(session: Session) {
  const metadata = session.user.app_metadata;
  if (metadata.provider === 'google') return true;
  if (!Array.isArray(metadata.providers) || !metadata.providers.includes('google')) return false;
  try {
    const payload = session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { amr } = JSON.parse(atob(payload)) as { amr?: { method?: string }[] };
    return Array.isArray(amr) && amr.some(entry => entry?.method === 'oauth');
  } catch {
    return true;
  }
}

export async function googleAccountRequest(token: string, body?: object): Promise<{ code: string; email?: string; referralOutcome?: string }> {
  try {
    const response = await fetch('/api/auth/google', {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(25_000),
    });
    const result = await response.json();
    if (typeof result?.code === 'string') return result;
    return { code: 'GOOGLE_AUTH_UNAVAILABLE' };
  } catch {
    return { code: 'GOOGLE_AUTH_UNAVAILABLE' };
  }
}
