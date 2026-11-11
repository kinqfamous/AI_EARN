'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { CoinFace } from '@/lib/diamond-flip/rules';
import styles from './GoldCoin.module.css';

/** Result is presentation data supplied by the server, never generated here. */
export function GoldCoin({ face = 'heads', motion = 'still', size = 160 }: {
  face?: CoinFace; motion?: 'still' | 'select' | 'preview' | 'showcase' | 'settled'; size?: number;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const [active, setActive] = useState(false);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let visible = false;
    const update = () => setActive(visible && document.visibilityState === 'visible');
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; update(); });
    observer.observe(element);
    document.addEventListener('visibilitychange', update);
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', update); };
  }, []);
  const style = { '--coin-size': `${size}px`, '--coin-end': face === 'heads' ? '2160deg' : '2340deg' } as CSSProperties;
  return <span ref={root} className={styles.stage} style={style} role="img" aria-label={`Gold coin: ${face}`}>
    <span className={`${styles.coin} ${styles[motion]} ${face === 'tails' ? styles.tailsUp : ''}`} style={{ animationPlayState: active ? 'running' : 'paused' }}>
      <span className={`${styles.face} ${styles.heads}`} aria-hidden="true"><svg viewBox="0 0 80 80"><path d="M15 29 26 15h28l11 14-25 36Z M15 29h50 M26 15l14 50 14-50 M26 29l14-14 14 14"/></svg><small>HEADS</small></span>
      <span className={`${styles.face} ${styles.tails}`} aria-hidden="true"><svg viewBox="0 0 80 80"><g transform="rotate(180 40 40)"><path d="M15 29 26 15h28l11 14-25 36Z M15 29h50 M26 15l14 50 14-50 M26 29l14-14 14 14"/></g></svg><small>TAILS</small></span>
    </span>
  </span>;
}
