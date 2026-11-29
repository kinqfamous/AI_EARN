import { BlogImage } from './BlogImage';
import { PrivateBlogImage } from './PrivateBlogImage';
import { mediaPath, safeArticleHref } from '@/lib/blog/schema';
import { createElement, Fragment, type ReactNode } from 'react';

type DocumentNode = {
  type?: string;
  content?: DocumentNode[];
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: {type: string; attrs?: Record<string, unknown>}[];
};

const childrenOf = (node: DocumentNode) => Array.isArray(node.content) ? node.content : [];
const asDocument = (value: unknown): DocumentNode => value && typeof value === 'object' ? value as DocumentNode : {};
const nodeText = (node: DocumentNode): string => typeof node.text === 'string' ? node.text : childrenOf(node).map(nodeText).join('');
const headingLevel = (node: DocumentNode) => Math.min(6, Math.max(2, Number(node.attrs?.level) || 2));
const headingId = (node: DocumentNode, index: number) => 'section-' + (index + 1) + '-' +
  nodeText(node).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 70);
const blockTags: Record<string, string> = {
  paragraph: 'p', bulletList: 'ul', orderedList: 'ol', listItem: 'li',
  blockquote: 'blockquote', tableRow: 'tr', tableHeader: 'th', tableCell: 'td',
};
const markTags: Record<string, string> = { bold: 'strong', italic: 'em', underline: 'u', strike: 's', code: 'code', subscript:'sub', superscript:'sup' };

export function documentOutline(content: unknown) {
  return childrenOf(asDocument(content)).flatMap((node, index) => node.type === 'heading' && nodeText(node).trim()
    ? [{ id: headingId(node, index), title: nodeText(node), level: headingLevel(node) }] : []);
}

export function ArticleBody({ content, mediaDimensions, privateMedia = false }: {
  content: unknown; mediaDimensions?: Record<string,{width:number;height:number}>; privateMedia?:boolean;
}) {
  function render(node: DocumentNode, index: number): ReactNode {
    if (node.type === 'text') {
      const styled = (node.marks ?? []).reduce<ReactNode>((value, mark) => {
        if (Object.hasOwn(markTags, mark.type)) return createElement(markTags[mark.type], null, value);
        const href = mark.type === 'link' ? safeArticleHref(mark.attrs?.href) : null;
        return href ? <a href={href} rel={href.startsWith('https:') ? 'noopener noreferrer' : undefined}>{value}</a> : value;
      }, typeof node.text === 'string' ? node.text : '');
      return <Fragment key={index}>{styled}</Fragment>;
    }
    const children = childrenOf(node).map(render);
    if (node.type === 'heading') return createElement('h' + headingLevel(node), { id: headingId(node, index), key: index }, children);
    if (node.type === 'hardBreak') return <br key={index}/>;
    if (node.type === 'horizontalRule') return <hr key={index}/>;
    if (node.type === 'codeBlock') return <pre key={index}><code>{children}</code></pre>;
    if (node.type === 'table') return <div className="blog-table-wrap" key={index}><table><tbody>{children}</tbody></table></div>;
    if (node.type === 'image') {
      const src = node.attrs?.src;
      if (typeof src !== 'string' || !mediaPath.test(src)) return null;
      const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : '';
      const dimensions = mediaDimensions?.[src] ?? {width:1200,height:675};
      if (privateMedia) return <PrivateBlogImage key={index} id={mediaPath.exec(src)![1]} alt={alt} {...dimensions}/>;
      return <BlogImage className="blog-inline-image" key={index} src={src} alt={alt} {...dimensions}/>;
    }
    const tag = node.type && Object.hasOwn(blockTags, node.type) ? blockTags[node.type] : null;
    const attributes = node.type==='orderedList' ? {start:Number(node.attrs?.start)||1}
      : node.type==='tableCell'||node.type==='tableHeader'
        ? {colSpan:Number(node.attrs?.colspan)||1,rowSpan:Number(node.attrs?.rowspan)||1} : {};
    return tag ? createElement(tag, { key:index,...attributes }, children) : null;
  }
  return <div className="blog-prose">{childrenOf(asDocument(content)).map(render)}</div>;
}
