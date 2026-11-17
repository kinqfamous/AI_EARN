import { Fragment } from 'react';

// Render the assistant's common formatting as React text nodes, never HTML.
// Code is matched first so examples containing ** keep their literal meaning.
const formatting = /(```[\s\S]*?(?:```|$)|`[^`\n]+`|\\\*\\\*(?=\S)[\s\S]*?\S\\\*\\\*|\\_\\_(?=\S)[\s\S]*?\S\\_\\_|\*\*(?=\S)[\s\S]*?\S\*\*|__(?=\S)[\s\S]*?\S__|(?:^|\n)[ \t]*(?:\\\*|[*+-])[ \t]+|\\[\\`*_])/g;

export function ChatMessageContent({ content }: { content: string }) {
  return <>{content.split(formatting).map((part, index) => {
    if (index % 2 === 0) return <Fragment key={index}>{part}</Fragment>;
    if (part.startsWith('```')) {
      const body = part.slice(3).replace(/```$/, '').replace(/^(?:[\w+-]+)?\r?\n/, '');
      return <code key={index} style={{ display: 'block', whiteSpace: 'pre-wrap' }}>{body}</code>;
    }
    if (part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.startsWith('\\*\\*') || part.startsWith('\\_\\_')) return <strong key={index}>{part.slice(4, -4)}</strong>;
    if (part.startsWith('\\') && part.length === 2) return <Fragment key={index}>{part.slice(1)}</Fragment>;
    if (/^(?:\n)?[ \t]*(?:\\\*|[*+-])[ \t]+$/.test(part)) return <Fragment key={index}>{part.replace(/(?:\\\*|[*+-])[ \t]+$/, '• ')}</Fragment>;
    if ((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('__') && part.endsWith('__'))) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    return <Fragment key={index}>{part}</Fragment>;
  })}</>;
}
