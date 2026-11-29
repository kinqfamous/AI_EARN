import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { BlogListing } from '@/components/blog/BlogPublic';
import { listArticles } from '@/lib/blog/server';
import { hasIndexableListingParams, listingCanonical, parseListing, type ListingParams } from '../../listing-params';

type Props = { params:{slug:string}; searchParams:ListingParams };
const read = cache(async (slug:string, query:string, page:number) => {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 100) notFound();
  const result = await listArticles({ category:slug, query, page });
  const category = result.categories.find(item => item.slug === slug);
  if (!category || category.articleCount < 2) notFound();
  return { ...result, category };
});

export async function generateMetadata({params, searchParams}:Props):Promise<Metadata> {
  const {page, query} = parseListing(searchParams);
  const {category,total} = await read(params.slug, query, page);
  const title = category.name + ' | AI EARN Blog';
  const description = category.description || 'Published AI EARN articles about ' + category.name.toLowerCase() + '.';
  const canIndex = hasIndexableListingParams(searchParams,page) && (page===1 || total>(page-1)*12);
  const canonical = listingCanonical('/blog/category/' + category.slug, canIndex ? page : 1);
  return {title,description,alternates:{canonical},
    openGraph:{type:'website',title,description,url:canonical,siteName:'AI EARN',images:['/opengraph-image']},
    twitter:{card:'summary_large_image',title,description,images:['/opengraph-image']},
    robots:canIndex?undefined:{index:false,follow:true}};
}

export default async function CategoryPage({params,searchParams}:Props) {
  const {page, query} = parseListing(searchParams);
  const result = await read(params.slug, query, page);
  return <BlogListing {...result} featured={null} query={query} page={page}/>;
}
