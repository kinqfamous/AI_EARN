import type { Metadata } from 'next';
import { BlogImage } from '@/components/blog/BlogImage';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import { cache } from 'react';
import { ArticleBody, documentOutline } from '@/components/blog/ArticleBody';
import { ArticleCard, SITE, blogPath, dateLabel, mediaUrl } from '@/components/blog/BlogPublic';
import { BlogEngagement } from '@/components/blog/Engagement';
import { BlogViews } from '@/components/blog/BlogViews';
import { NewsletterForm } from '@/components/blog/NewsletterForm';
import { ShareArticle } from '@/components/blog/ShareArticle';
import { readArticle } from '@/lib/blog/server';

type Props = { params:{slug:string}; searchParams?: Record<string, string | string[] | undefined> };
const read = cache(async (slug:string) => {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 100) notFound();
  const result = await readArticle(slug);
  if (result.redirect && result.redirect !== slug) permanentRedirect(blogPath(result.redirect));
  if (!result.article) notFound();
  return { article:result.article, related:result.related };
});
const jsonLd = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

export async function generateMetadata({params,searchParams}:Props): Promise<Metadata> {
  const {article} = await read(params.slug);
  const title = article.seoTitle || article.title + ' | AI EARN Blog';
  const description = article.metaDescription || article.excerpt;
  const url = blogPath(article.slug);
  const imageId = article.socialImageId || article.coverId;
  const image = imageId ? mediaUrl(imageId) : '/opengraph-image';
  return {
    title, description, authors:[{name:article.author}], alternates:{canonical:url, types:{'application/rss+xml':'/blog/rss.xml'}},
    openGraph:{ type:'article', title, description, url, siteName:'AI EARN', publishedTime:article.publicationAt,
      modifiedTime:article.updatedAt, authors:[article.author], images:[{url:image, alt:article.coverAlt || article.title}] },
    twitter:{card:'summary_large_image',title,description,images:[image]},
    robots:Object.keys(searchParams??{}).length?{index:false,follow:true}:undefined,
  };
}

export default async function ArticlePage({params}:Props) {
  const {article,related} = await read(params.slug);
  const canonical = SITE + blogPath(article.slug);
  const outline = documentOutline(article.content);
  const imageId = article.socialImageId || article.coverId;
  const json = {'@context':'https://schema.org','@graph':[
    {'@type':'BlogPosting',headline:article.title,description:article.excerpt,
      author:article.author.toLowerCase()==='ai earn'
        ? article.author : {'@type':'Person',name:article.author},
      publisher:{'@id':SITE+'/#organization'},
      ...(imageId ? {image:[SITE+mediaUrl(imageId)]} : {}),
      datePublished:article.publicationAt,dateModified:article.updatedAt,mainEntityOfPage:canonical,url:canonical},
    {'@type':'BreadcrumbList',itemListElement:[
      {'@type':'ListItem',position:1,name:'AI EARN',item:SITE},
      {'@type':'ListItem',position:2,name:'Blog',item:SITE+'/blog'},
      {'@type':'ListItem',position:3,name:article.title,item:canonical}]},
  ]};
  return <>
    <script type="application/ld+json" dangerouslySetInnerHTML={{__html:jsonLd(json)}}/>
    <article className="blog-article">
      <nav className="blog-breadcrumb" aria-label="Breadcrumb"><Link href="/blog">Back to Blog</Link>{article.category && <span>{article.category.name}</span>}</nav>
      <header className="blog-article-heading">
        <h1>{article.title}</h1><p>{article.excerpt}</p>
        <div className="blog-meta"><span>By {article.author}</span><time dateTime={article.publicationAt}>{dateLabel(article.publicationAt)}</time><span>{article.readingTime} min read</span><BlogViews articleId={article.id} initialViews={article.viewCount}/></div>
        {Date.parse(article.updatedAt) > Date.parse(article.publicationAt) + 86_400_000 &&
          <p className="blog-update">Updated <time dateTime={article.updatedAt}>{dateLabel(article.updatedAt)}</time></p>}
      </header>
      {article.coverId && <BlogImage className="blog-article-cover" src={mediaUrl(article.coverId)} alt={article.coverAlt} width={article.coverWidth || 1200} height={article.coverHeight || 630} priority/>}
      {outline.length >= 3 && <nav className="blog-outline" aria-label="Table of contents"><h2>In this article</h2>
        <ol>{outline.map(item => <li key={item.id}><a href={'#' + item.id}>{item.title}</a></li>)}</ol>
      </nav>}
      <ArticleBody content={article.content} mediaDimensions={article.mediaDimensions}/>
      {article.tags.length > 0 && <ul className="blog-tags" aria-label="Article tags">{article.tags.map(tag => <li key={tag.id}>{tag.name}</li>)}</ul>}
      <ShareArticle url={canonical} title={article.title}/>
      <p className="blog-cta">Put these ideas into practice with <Link href="/register">an AI EARN account</Link>.</p>
    </article>
    <NewsletterForm source="article"/>
    <BlogEngagement articleId={article.id} slug={article.slug} likes={article.likes} comments={article.comments}
      likeCount={article.likeCount} commentCount={article.commentCount}/>
    {related.length > 0 && <section className="blog-section"><h2>Related articles</h2><div className="blog-grid">
      {related.map(item => <ArticleCard key={item.id} article={item}/>)}</div></section>}
  </>;
}
