'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { flipApi } from '@/components/diamond-flip/client';
import { acceptGameTerms, readGameTerms, type GameTermsStatus, type TermsGame } from '@/lib/earn-more/game-terms';
import styles from './GameAccessButton.module.css';

export function GameAccessButton({ game, name, href, children, label }: {
  game: TermsGame; name: string; href: string; children: ReactNode; label: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<GameTermsStatus | null>(null);
  const [checked, setChecked] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const lock = useRef(false), mounted = useRef(true), trigger = useRef<HTMLButtonElement>(null), dialog = useRef<HTMLElement>(null);
  const modalOpen = Boolean(status || error);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const close = () => { if (!lock.current) { setStatus(null); setChecked(false); setError(''); trigger.current?.focus(); } };
  useEffect(() => {
    setChecked(false);
    if (!modalOpen) return;
    dialog.current?.focus();
    dialog.current?.scrollTo({ top: 0 });
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !lock.current) { setStatus(null); setError(''); trigger.current?.focus(); }
      if (event.key !== 'Tab') return;
      const controls = dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]');
      if (!controls?.length) { event.preventDefault(); return; }
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keyboard);
    return () => document.removeEventListener('keydown', keyboard);
  }, [modalOpen, status?.terms.version]);

  const enter = async (accept = false) => {
    if (lock.current || (accept && (!status || !checked))) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const next = accept ? await acceptGameTerms(game, status!.terms.version, flipApi) : await readGameTerms(game, flipApi);
      if (!mounted.current) return;
      if (next.termsAccepted) { router.push(href); setStatus(null); }
      else {
        setStatus(next); setChecked(false);
        if (accept) setError('The current terms require acceptance. Please review the version shown.');
      }
    } catch (cause) {
      if (!mounted.current) return;
      setError(cause instanceof Error ? cause.message : 'Unable to check game terms. Please try again.');
      if (accept) {
        try {
          const current = await readGameTerms(game, flipApi);
          if (!mounted.current) return;
          if (current.terms.version !== status?.terms.version) { setStatus(current); setChecked(false); }
        } catch { /* Keep the original error and allow an explicit retry. */ }
      }
    }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  };

  return <>
    <button ref={trigger} type="button" className="btn btn-primary" aria-label={label} disabled={busy} onClick={() => void enter()}>{busy && !status ? 'Checking…' : children}</button>
    {error && !status && <div className="overlay"><section ref={dialog} tabIndex={-1} className={`dialog ${styles.dialog} ${styles.errorDialog}`} role="dialog" aria-modal="true" aria-label={`${name} access unavailable`}><p role="alert">{error}</p><button type="button" className="btn" onClick={close}>Close</button></section></div>}
    {status && <div className="overlay" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
      <section ref={dialog} className={`dialog ${styles.dialog} ${styles.termsDialog}`} role="dialog" aria-modal="true" aria-labelledby={`${game}-terms-title`} tabIndex={-1}>
        <h3 id={`${game}-terms-title`}>{name} — Terms &amp; Conditions</h3>
        <p>Please read before playing. Version {status.terms.version}.</p>
        <div className={styles.body} tabIndex={0}>{status.terms.body}</div>
        <label className={styles.checkbox}><input type="checkbox" checked={checked} disabled={busy} onChange={event => setChecked(event.target.checked)}/><span>I have read and agree to the Terms &amp; Conditions.</span></label>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={`actions ${styles.actions}`}><button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy || !checked} onClick={() => void enter(true)}>{busy ? 'Saving…' : 'I Agree & Continue'}</button></div>
      </section>
    </div>}
  </>;
}
