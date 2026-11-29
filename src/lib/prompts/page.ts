import 'server-only';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { emptyCatalog, libraryEnabled, promptMaxOffset, promptPageSize, promptSlug, readCatalog } from './server';

export const libraryDescription='Explore daily AI prompt suggestions for business, learning, careers, and creativity in the AI EARN Prompt Library.';
export type PromptSearch = { q?: string | string[]; offset?: string | string[] };
export function options(search:PromptSearch) {
  const query=typeof search.q==='string'?search.q.trim().slice(0,120):'';
  const raw=typeof search.offset==='string'?Number(search.offset):0;
  const offset=Number.isSafeInteger(raw)&&raw>=0&&raw<=promptMaxOffset?Math.floor(raw/promptPageSize)*promptPageSize:0;
  return {query,offset};
}
export function promptMetadata(path:string,title:string,description:string,index:boolean):Metadata {
  const pageTitle=`${title} | AI EARN`;
  return {title:pageTitle,description,alternates:{canonical:path},
    openGraph:{title:pageTitle,description,url:path,type:'website',images:['/opengraph-image']},
    twitter:{card:'summary_large_image',title:pageTitle,description,images:['/opengraph-image']},
    robots:index?undefined:{index:false,follow:true}};
}
export async function catalogForPage({slug,query,offset}:{slug?:string;query:string;offset:number}) {
  if (!libraryEnabled() || (slug && !promptSlug.test(slug))) notFound();
  try {
    if (!slug) return {catalog:await readCatalog({query,offset}),unavailable:false};
    const first=await readCatalog({slug});
    if (first.categories.some(item=>item.slug===slug)) {
      return {catalog:await readCatalog({query,offset,category:slug}),category:slug,unavailable:false};
    }
    return {catalog:first,selected:first.items[0],unavailable:false};
  } catch {
    const fallback=emptyCatalog.categories.some(item=>item.slug===slug)?slug:undefined;
    return {catalog:{...emptyCatalog,page:Math.floor(offset/promptPageSize)+1},category:fallback,unavailable:true};
  }
}
