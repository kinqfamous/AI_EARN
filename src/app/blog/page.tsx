import type { Metadata } from 'next';
import { cache } from 'react';
import { BlogListing } from '@/components/blog/BlogPublic';
import { listArticles } from '@/lib/blog/server';
import { hasIndexableListingParams, listingCanonical, parseListing, type ListingParams } from './listing-params';

const read = cache((page:number,query:string,category:string)=>listArticles({page,query,category}));

export async function generateMetadata({searchParams}:{searchParams:ListingParams}): Promise<Metadata> {
  const {page,query,categorySlug} = parseListing(searchParams);
  const title = 'AI EARN Blog | AI, Productivity, Careers & More';
  const description = 'Read practical AI guides, career and productivity articles, and product updates from the AI EARN rewards ecosystem.';
  const validParams = hasIndexableListingParams(searchParams,page);
  const canIndex = validParams && (page===1 || (await read(page,query,categorySlug)).total>(page-1)*12);
  const canonical = listingCanonical('/blog', canIndex ? page : 1);
  return {
    title, description, alternates:{canonical, types:{'application/rss+xml':'/blog/rss.xml'}},
    openGraph:{type:'website',title,description,url:canonical,siteName:'AI EARN',images:['/opengraph-image']},
    twitter:{card:'summary_large_image',title,description,images:['/opengraph-image']},
    robots:canIndex?undefined:{index:false,follow:true},
  };
}

export default async function BlogPage({searchParams}:{searchParams:ListingParams}) {
  const {page, query, categorySlug} = parseListing(searchParams);
  const result = await read(page,query,categorySlug);
  return <BlogListing {...result} page={page} query={query} categoryFilter={categorySlug}/>;
}
