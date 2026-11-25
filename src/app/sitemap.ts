import type { MetadataRoute } from 'next';

export const revalidate = 60;

const siteUrl = 'https://aiearn.chat/';

export default function sitemap(): MetadataRoute.Sitemap | Promise<MetadataRoute.Sitemap> {
  const existing = [
    { url: siteUrl },
    { url: `${siteUrl}roadmap` },
    { url: `${siteUrl}careers` },
  ];
  if (process.env.PROMPT_LIBRARY_ENABLED!=='true') return existing;
  return promptEntries(existing);
}

async function promptEntries(existing: MetadataRoute.Sitemap): Promise<MetadataRoute.Sitemap> {
  const {readCatalog,readPromptSitemap,promptSlug}=await import('../lib/prompts/server');
  const {initialCategories}=await import('../lib/prompts/catalog');
  const [catalog,prompts]=await Promise.all([readCatalog().catch(()=>null),readPromptSitemap().catch(()=>[])]);
  return [
    ...existing,{url:`${siteUrl}prompts`},
    ...(catalog?.categories ?? initialCategories).map(category=>({url:`${siteUrl}prompts/${category.slug}`})),
    ...prompts.filter(item=>promptSlug.test(item.slug)&&Number.isFinite(Date.parse(item.updatedAt)))
      .map(item=>({url:`${siteUrl}prompts/${item.slug}`,lastModified:new Date(item.updatedAt)})),
  ];
}
