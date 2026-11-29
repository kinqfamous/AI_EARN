import { z } from 'zod';
import { adminRpc } from '@/lib/admin/auth';
import { articleDocumentFacts, blogId, blogSlug, blogStates, parseArticle } from '@/lib/blog/schema';
import { blogAdminAccess, blogAdminFailure, blogAdminResponse, readBlogBytes } from '@/lib/blog/admin';

export const dynamic='force-dynamic';
const listQuery=z.object({
  section:z.enum(['list','article','overview','taxonomy']).default('list'),
  id:blogId.optional(),q:z.string().trim().max(100).default(''),
  state:z.enum(['',...blogStates]).default(''),
  page:z.coerce.number().int().min(1).max(10000).default(1),
});
const revision=z.number().int().positive().max(2147483647);
const saveArticle=z.object({
  action:z.enum(['save','publish','schedule']),
  id:blogId.optional(),revision:revision.optional(),
  article:z.unknown(),publicationAt:z.string().datetime({offset:true}).nullable().optional(),
});
const editStatus=z.object({action:z.enum(['unpublish','archive','delete','duplicate']),id:blogId,revision,
  confirmed:z.boolean().optional()});
const kind=z.enum(['category','tag']);
const saveTaxonomy=z.object({action:z.literal('taxonomy'),kind,id:blogId.optional(),
  name:z.string().trim().min(1).max(100),slug:blogSlug,description:z.string().trim().max(400).optional(),
  archived:z.boolean().optional()});
const deleteTaxonomy=z.object({action:z.literal('deleteTaxonomy'),kind,id:blogId,confirmed:z.boolean().optional()});
const edit=z.union([saveArticle,editStatus,saveTaxonomy,deleteTaxonomy]);

export async function GET(request:Request) {
  const actor=await blogAdminAccess(request);
  if (actor instanceof Response) return actor;
  const parsed=listQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return blogAdminResponse({code:'BLOG_INVALID_REQUEST'},400);
  const {section,id,q,state,page}=parsed.data;
  try {
    return blogAdminResponse(await adminRpc('blog_admin_read',{
      p_actor:actor.userId,p_section:section,p_id:id??null,p_q:q,p_state:state,p_page:page,
    }));
  } catch (error) { return blogAdminFailure(error); }
}

export async function POST(request:Request) {
  const actor=await blogAdminAccess(request,true);
  if (actor instanceof Response) return actor;
  let body:unknown;
  try { body=JSON.parse((await readBlogBytes(request,400_000)).toString('utf8')); }
  catch (error) { return blogAdminResponse({code:'BLOG_INVALID_REQUEST'},error instanceof Error&&error.message==='BLOG_REQUEST_TOO_LARGE'?413:400); }
  const parsed=edit.safeParse(body);
  if (!parsed.success) return blogAdminResponse({code:'BLOG_INVALID_REQUEST',fields:parsed.error.issues.map(issue=>issue.path.join('.'))},400);
  const input=parsed.data;
  if ((input.action==='delete'||input.action==='deleteTaxonomy')&&input.confirmed!==true) {
    return blogAdminResponse({code:'BLOG_CONFIRM_DELETE'},400);
  }
  try {
    if (input.action==='taxonomy'||input.action==='deleteTaxonomy') {
      return blogAdminResponse(await adminRpc('blog_admin_taxonomy',{
        p_actor:actor.userId,p_kind:input.kind,p_action:input.action==='taxonomy'?'save':'delete',
        p_value:input.action==='taxonomy'?input:null,p_id:input.id??null,
      }));
    }

    let article:Record<string,unknown>|null=null;
    let mediaIds:string[]=[];
    if ('article' in input) {
      const sanitized=parseArticle(input.article);
      if (!sanitized.article) return blogAdminResponse({code:'BLOG_INVALID_ARTICLE',fields:sanitized.fields},400);
      const facts=articleDocumentFacts(sanitized.article.content);
      if (input.action!=='save') {
        const fields=(['title','excerpt','author','coverId','coverAlt','categoryId'] as const)
          .filter(field=>!sanitized.article[field]);
        if (fields.length||!facts.wordCount) return blogAdminResponse({code:'BLOG_INCOMPLETE_ARTICLE',
          fields:[...fields,...(facts.wordCount?[]:['content'])]},400);
        if (facts.missingAlt) return blogAdminResponse({code:'BLOG_IMAGE_ALT_REQUIRED',fields:['content']},400);
      }
      const {coverId,socialImageId}=sanitized.article;
      mediaIds=[...new Set([...facts.mediaIds,coverId,socialImageId].filter((id):id is string=>Boolean(id)))];
      article={...sanitized.article,wordCount:facts.wordCount,readingTime:facts.readingTime};
    }
    const result=await adminRpc('blog_admin_article',{
      p_actor:actor.userId,p_action:input.action,p_id:input.id??null,p_revision:input.revision??null,
      p_article:article,p_publication:'publicationAt' in input?input.publicationAt??null:null,p_media:mediaIds,
    });
    return blogAdminResponse(result);
  } catch (error) { return blogAdminFailure(error); }
}
