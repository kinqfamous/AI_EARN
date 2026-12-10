import { z } from 'zod';

export const blogId = z.string().uuid();
export const blogSlug = z.string().trim().min(1).max(96).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const articleSlug = blogSlug.refine(slug => slug !== 'category' && slug !== 'media');
export const mediaPath = /^\/blog\/media\/([0-9a-f-]{36})$/i;
export const blogStates = ['draft', 'scheduled', 'published', 'archived'] as const;
export type BlogState = typeof blogStates[number];

export type EditorMark = {type:string; attrs?:Record<string,string>};
export type EditorNode = {
  type:string;
  attrs?:Record<string,string|number|boolean>;
  content?:EditorNode[];
  text?:string;
  marks?:EditorMark[];
};

const stateField = z.object({
  title:z.string().trim().max(160),
  slug:articleSlug,
  excerpt:z.string().trim().max(400),
  coverId:blogId.nullable(),
  coverAlt:z.string().trim().max(220),
  author:z.string().trim().max(100),
  categoryId:blogId.nullable(),
  tagIds:z.array(blogId).max(15).transform(ids => [...new Set(ids)]),
  content:z.unknown(),
  featured:z.boolean(),
  likes:z.boolean(),
  comments:z.boolean(),
  seoTitle:z.string().trim().max(100),
  metaDescription:z.string().trim().max(255),
  socialImageId:blogId.nullable(),
}).strict();

export type ArticleInput = Omit<z.input<typeof stateField>,'content'> & {content:EditorNode};
export type Taxonomy = {id:string;name:string;slug:string;description:string;archived:boolean};
export type BlogArticle = ArticleInput & {
  id:string;
  publicationAt:string;
  updatedAt:string;
  category:Taxonomy|null;
  tags:Taxonomy[];
  likeCount:number;
  commentCount:number;
  viewCount?:number;
  readingTime:number;
  coverWidth:number|null;
  coverHeight:number|null;
  mediaDimensions:Record<string,{width:number;height:number}>;
};
export type BlogList = {articles:BlogArticle[];featured:BlogArticle|null;categories:Array<Taxonomy&{articleCount:number}>;total:number};
export type BlogDetail = {article:BlogArticle|null;related:BlogArticle[];redirect?:string};
export type BlogSitemapEntry = {slug:string;updatedAt:string};
export type AdminBlogArticle = {
  id:string;
  revision:number;
  state:BlogState;
  publicationAt:string|null;
  updatedAt:string;
  article:ArticleInput;
  published?:ArticleInput|null;
  category:Taxonomy|null;
};

export function slugifyBlogTitle(title:string) {
  return title.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,'-')
    .replace(/^-|-$/g,'').slice(0,96).replace(/-$/,'');
}

export function safeArticleHref(value:unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\\]/.test(value)) return null;
  if (/^#[-\w]+$/.test(value) || (value.startsWith('/') && !value.startsWith('//'))) return value;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

const blocks = ['paragraph','heading','blockquote','codeBlock','bulletList','orderedList','table','image','horizontalRule'];
const inline = ['text','hardBreak'];
const allowedChildren:Record<string,string[]> = {
  doc:blocks, paragraph:inline, heading:inline, blockquote:blocks, codeBlock:['text'],
  bulletList:['listItem'], orderedList:['listItem'], listItem:blocks,
  table:['tableRow'], tableRow:['tableCell','tableHeader'], tableCell:blocks, tableHeader:blocks,
};
const supportedMarks = ['bold','italic','underline','strike','code','link','subscript','superscript'];
const object = (value:unknown):Record<string,unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : {};
const boundedInt = (value:unknown,min:number,max:number,fallback:number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

export function parseArticle(value:unknown) {
  const result = stateField.safeParse(value);
  if (!result.success) return {fields:result.error.issues.map(issue => issue.path.join('.'))};
  try {
    return {article:{...result.data,content:sanitizeEditorDocument(result.data.content)} satisfies ArticleInput};
  } catch {
    return {fields:['content']};
  }
}

export function sanitizeEditorDocument(value:unknown):EditorNode {
  let nodes=0, textSize=0;
  function visit(value:unknown, accepted:string[], depth:number):EditorNode {
    const raw = object(value);
    if (++nodes > 4500 || depth > 18 || typeof raw.type !== 'string' || !accepted.includes(raw.type)) throw new Error('BLOG_INVALID_CONTENT');
    const type = raw.type;
    const attrs = object(raw.attrs);
    if (type === 'text') {
      if (typeof raw.text !== 'string' || !raw.text || (textSize+=raw.text.length)>100000) throw new Error('BLOG_INVALID_CONTENT');
      const seen=new Set<string>();
      const marks=(Array.isArray(raw.marks)?raw.marks:[]).flatMap((value):EditorMark[] => {
        const mark=object(value);
        if (typeof mark.type!=='string'||!supportedMarks.includes(mark.type)||seen.has(mark.type)) return [];
        seen.add(mark.type);
        if (mark.type!=='link') return [{type:mark.type}];
        const href=safeArticleHref(object(mark.attrs).href);
        return href?[{type:'link',attrs:{href}}]:[];
      });
      return {type,text:raw.text,...(marks.length?{marks}:{})};
    }
    if (type === 'image') {
      const image = typeof attrs.src === 'string' ? mediaPath.exec(attrs.src) : null;
      if (!image || !blogId.safeParse(image[1]).success) throw new Error('BLOG_INVALID_MEDIA');
      return {type,attrs:{src:'/blog/media/'+image[1].toLowerCase(),alt:typeof attrs.alt==='string'?attrs.alt.trim().slice(0,220):''}};
    }
    const children=allowedChildren[type];
    const content=Array.isArray(raw.content)&&children ? raw.content.map(child=>visit(child,children,depth+1)) : [];
    if (type==='heading') return {type,attrs:{level:boundedInt(attrs.level,2,6,2)},content};
    if (type==='orderedList') return {type,attrs:{start:boundedInt(attrs.start,1,10000,1)},content};
    if (type==='tableCell'||type==='tableHeader') {
      return {type,attrs:{colspan:boundedInt(attrs.colspan,1,20,1),rowspan:boundedInt(attrs.rowspan,1,20,1)},content};
    }
    if (type === 'codeBlock' && typeof attrs.language==='string' && /^[\w+#-]{1,32}$/.test(attrs.language)) {
      return {type,attrs:{language:attrs.language},content};
    }
    return children ? {type,content} : {type};
  }
  return visit(value,['doc'],0);
}

export function articleDocumentFacts(content:EditorNode) {
  const fragments:string[] = [];
  const mediaIds = new Set<string>();
  let missingAlt = false;
  function collect(node:EditorNode) {
    if (node.text) fragments.push(node.text);
    if (node.type === 'image' && typeof node.attrs?.src === 'string') {
      const id=mediaPath.exec(node.attrs.src)?.[1];
      if (id) mediaIds.add(id);
      if (typeof node.attrs.alt!=='string'||!node.attrs.alt.trim()) missingAlt=true;
    }
    node.content?.forEach(collect);
  }
  collect(content);
  const wordCount = fragments.join(' ').trim().match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return {wordCount,readingTime:Math.max(1,Math.ceil(wordCount/220)),mediaIds:[...mediaIds],missingAlt};
}
