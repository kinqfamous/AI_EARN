import Image from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { BlogArticle, Taxonomy } from '@/lib/blog/schema';
import { BlogImage } from './BlogImage';
import { NewsletterForm } from './NewsletterForm';

export const SITE = 'https://aiearn.chat';
export const blogPath = (slug: string) => '/blog/' + slug;
export const mediaUrl = (id: string) => '/blog/media/' + id;
export const dateLabel = (value: string) => new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(value));

export function BlogShell({ children }: { children: ReactNode }) {
  return <div className="blog-shell">
    <header className="blog-header">
      <Link className="blog-brand" href="/"><Image src="/branding/ai-earn-logo.png" alt="" width={36} height={36}/>AI EARN</Link>
      <nav aria-label="Blog navigation"><Link href="/blog">Blog</Link><Link href="/login">Sign in</Link></nav>
    </header>
    <main className="blog-main">{children}</main>
    <footer className="blog-footer"><Link href="/">AI EARN</Link><Link href="/privacy-policy">Privacy Policy</Link><Link href="/blog/rss.xml">RSS</Link></footer>
  </div>;
}

export function ArticleCard({ article, featured = false }: { article: BlogArticle; featured?: boolean }) {
  return <article className={featured ? 'blog-card blog-card-featured' : 'blog-card'}>
    {article.coverId && <Link tabIndex={-1} href={blogPath(article.slug)} aria-hidden="true" className="blog-card-image">
      <BlogImage src={mediaUrl(article.coverId)} alt={article.coverAlt} width={article.coverWidth || 1200} height={article.coverHeight || 630} priority={featured} sizes={featured ? '(max-width: 560px) 100vw, 620px' : '(max-width: 560px) 100vw, (max-width: 840px) 50vw, 380px'}/>
    </Link>}
    <div className="blog-card-copy">
      {article.category && <span className="blog-category">{article.category.name}</span>}
      <h3><Link href={blogPath(article.slug)}>{article.title}</Link></h3>
      <p>{article.excerpt}</p>
      <div className="blog-meta"><span>{article.author}</span><time dateTime={article.publicationAt}>{dateLabel(article.publicationAt)}</time><span>{article.readingTime} min read</span></div>
      <div className="blog-card-end">
        <Link href={blogPath(article.slug)} aria-label={'Read article: ' + article.title}>Read Article</Link>
        <span>{article.likes && <span>{article.likeCount} likes</span>}{article.comments && <span>{article.commentCount} comments</span>}</span>
      </div>
    </div>
  </article>;
}

export function BlogListing({ articles, featured, categories, total, page, query, category, categoryFilter = '' }:{
  articles:BlogArticle[]; featured:BlogArticle|null; categories:(Taxonomy&{articleCount:number})[]; total:number; page:number; query:string; category?:Taxonomy;categoryFilter?:string;
}) {
  const path = category ? '/blog/category/' + category.slug : '/blog';
  const pageLimit = 12;
  const pages = Math.max(1, Math.ceil(total / pageLimit));
  function urlFor(p: number) {
    const params = new URLSearchParams();
    if (categoryFilter) params.set('category',categoryFilter);
    if (query) params.set('q', query);
    if (p > 1) params.set('page', String(p));
    return path + (params.size ? '?' + params : '');
  }
  return <>
    <div className="blog-hero">
      {category && <Link href="/blog">All articles</Link>}
      <h1>{category ? category.name : 'AI EARN Blog'}</h1>
      <p>{category?.description || 'Practical ideas on artificial intelligence, work, learning, and the digital economy. Explore guides and product updates from the AI EARN rewards ecosystem.'}</p>
      <form className="blog-search" action={path}>
        {categoryFilter && <input type="hidden" name="category" value={categoryFilter}/>}
        <label htmlFor="blog-search">Search articles</label>
        <div><input id="blog-search" name="q" type="search" maxLength={100} defaultValue={query} placeholder="Enter a topic or title"/><button className="btn btn-primary">Search</button></div>
      </form>
      {categories.length > 0 && <nav className="blog-categories" aria-label="Article categories">
        <Link href="/blog" aria-current={!category && !categoryFilter ? 'page' : undefined}>All topics</Link>
        {categories.map(item => <Link key={item.id} href={item.articleCount>=2?'/blog/category/'+item.slug:'/blog?category='+item.slug}
          aria-current={(category?.slug||categoryFilter)===item.slug?'page':undefined}>{item.name}</Link>)}
      </nav>}
    </div>
    {featured && !query && page === 1 && !category && !categoryFilter && <section className="blog-section"><h2>Featured article</h2><ArticleCard article={featured} featured/></section>}
    <NewsletterForm source="blog"/>
    <section className="blog-section">
      <h2>{query ? 'Search results' : 'Latest articles'}</h2>
      {articles.length ? <div className="blog-grid">{articles.map(article => <ArticleCard key={article.id} article={article}/>)}</div>
        : <p className="blog-empty">{query ? 'No published articles match your search.' : 'No articles have been published here yet.'}</p>}
      {pages > 1 && <nav className="blog-pagination" aria-label="Article pages">
        {page > 1 && <Link href={urlFor(page - 1)} rel="prev">Previous page</Link>}
        <span>Page {page} of {pages}</span>
        {page < pages && <Link href={urlFor(page + 1)} rel="next">Next page</Link>}
      </nav>}
    </section>
  </>;
}
