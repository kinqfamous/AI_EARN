'use client';
import { useState } from 'react';
import { Copy } from 'lucide-react';

export function ShareArticle({ url, title }: { url: string; title: string }) {
  const [message, setMessage] = useState('');
  const encoded = encodeURIComponent(url);
  async function copy() {
    try { await navigator.clipboard.writeText(url); setMessage('Link copied.'); }
    catch { setMessage('Copy this link: ' + url); }
  }
  return <div className="blog-share" aria-label="Share this article">
    <a href={'https://x.com/intent/post?url=' + encoded + '&text=' + encodeURIComponent(title)} rel="noopener noreferrer" target="_blank">Share on X</a>
    <a href={'https://www.linkedin.com/sharing/share-offsite/?url=' + encoded} rel="noopener noreferrer" target="_blank">Share on LinkedIn</a>
    <button type="button" className="btn" onClick={() => void copy()}><Copy size={15} aria-hidden="true"/> Copy link</button>
    <span role="status">{message}</span>
  </div>;
}
