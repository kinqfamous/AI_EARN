import type { MetadataRoute } from 'next';

export const revalidate = 60;

const siteUrl = 'https://aiearn.chat/';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const existing = [
    { url: siteUrl },
    { url: `${siteUrl}roadmap` },
    { url: `${siteUrl}careers` },
    { url: `${siteUrl}blog` },
  ];
  const [prompts, blog] = await Promise.all([
    process.env.PROMPT_LIBRARY_ENABLED === 'true' ? promptEntries(existing) : existing,
    blogEntries().catch(() => []),
  ]);
  return [...new Map([...prompts, ...blog].map(entry => [entry.url, entry])).values()];
}

async function blogEntries(): Promise<MetadataRoute.Sitemap> {
  const { blogSitemap } = await import('../lib/blog/server');
  const { articles, categories } = await blogSitemap();
  const entries = (records: typeof articles, prefix: string) => records
    .filter(item => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug))
    .map(item => ({ url: siteUrl + prefix + item.slug, lastModified: Number.isFinite(Date.parse(item.updatedAt)) ? new Date(item.updatedAt) : undefined }));
  return [...entries(articles, 'blog/'), ...entries(categories, 'blog/category/')];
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
