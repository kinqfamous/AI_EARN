import React from 'react';

type MessagePart = { text: string } | { text: string; href: string; external: boolean };

function safeHref(value: string): { href: string; external: boolean } | null {
  try {
    const parsed = new URL(value);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    const internal = host === 'aiearn.chat' || host.endsWith('.aiearn.chat') || host === 'localhost' || host === '127.0.0.1' || host === '::1';
    return { href: parsed.href, external: !internal };
  } catch {
    return null;
  }
}

function trimTrailingPunctuation(value: string) {
  let end = value.length;
  while (end > 0 && /[.,!?;:]/.test(value[end - 1])) end--;
  for (const [closing, opening] of [[')', '('], [']', '['], ['}', '{']]) {
    while (end > 0 && value[end - 1] === closing &&
      value.slice(0, end).split(closing).length > value.slice(0, end).split(opening).length) end--;
  }
  return { url: value.slice(0, end), suffix: value.slice(end) };
}

export function parseNotificationMessage(message: string): MessagePart[] {
  const parts: MessagePart[] = [];
  // Markdown link syntax is optional; ordinary pasted URLs are detected too.
  const pattern = /\[([^\]\r\n]+)\]\((https?:\/\/[^\s<>"'`]+?)\)|https?:\/\/[^\s<>"'`]+/gi;
  let cursor = 0;
  for (const match of message.matchAll(pattern)) {
    const full = match[0];
    const index = match.index ?? cursor;
    if (index > cursor) parts.push({ text: message.slice(cursor, index) });
    const markdownLabel = match[1];
    const rawUrl = markdownLabel ? match[2] : full;
    const trimmed = trimTrailingPunctuation(rawUrl);
    const safe = safeHref(trimmed.url);
    if (safe) {
      parts.push({ text: markdownLabel ?? trimmed.url, href: safe.href, external: safe.external });
      if (trimmed.suffix) parts.push({ text: trimmed.suffix });
    } else {
      parts.push({ text: full });
    }
    cursor = index + full.length;
  }
  if (cursor < message.length) parts.push({ text: message.slice(cursor) });
  return parts.length ? parts : [{ text: message }];
}

export function NotificationMessage({ message, className }: { message: string; className?: string }) {
  return <span className={className}>{parseNotificationMessage(message).map((part, index) =>
    'href' in part
      ? <a key={index} href={part.href} {...(part.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{part.text}</a>
      : <React.Fragment key={index}>{part.text}</React.Fragment>,
  )}</span>;
}
