import { listArticles } from '@/lib/blog/server';

const SITE = 'https://aiearn.chat';
const characters: Record<string, string> = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;'};
const xml = (value: string) => value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/[&<>"']/g, character => characters[character]);

export const dynamic = 'force-dynamic';
export async function GET() {
  const {articles} = await listArticles({});
  const items = articles.map(article => {
    const url = SITE + '/blog/' + article.slug;
    return '<item><title>' + xml(article.title) + '</title><description>' + xml(article.excerpt) + '</description><link>' +
      xml(url) + '</link><guid isPermaLink="false">urn:uuid:' + xml(article.id) + '</guid><pubDate>' +
      new Date(article.publicationAt).toUTCString() + '</pubDate><dc:creator>' + xml(article.author) + '</dc:creator>' +
      (article.category ? '<category>' + xml(article.category.name) + '</category>' : '') + '</item>';
  }).join('');
  return new Response('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>AI EARN Blog</title><description>Guides, educational articles, and updates from AI EARN.</description><link>'+SITE+'/blog</link><atom:link href="'+SITE+'/blog/rss.xml" rel="self" type="application/rss+xml"/>'+items+'</channel></rss>',
    {headers:{'Content-Type':'application/rss+xml; charset=utf-8', 'Cache-Control':'public, max-age=0, s-maxage=60'}});
}
