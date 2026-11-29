import 'server-only';
import { cache } from 'react';
import { adminDbConfig, adminRpc } from '@/lib/admin/auth';
import { articleSlug, blogSlug, type BlogDetail, type BlogList, type BlogSitemapEntry } from './schema';

const emptyList:BlogList = {articles:[],featured:null,categories:[],total:0};
const missingArticle:BlogDetail = {article:null,related:[]};

export const listArticles = async ({query='',category='',page=1}:{query?:string;category?:string;page?:number} = {}) => {
  if (!adminDbConfig().configured) return emptyList;
  const validCategory=category?blogSlug.safeParse(category):null;
  if (validCategory&&!validCategory.success) return emptyList;
  return adminRpc<BlogList>('blog_public_list',{
    p_q:query.trim().slice(0,100),p_category:validCategory?.data??'',p_page:Math.min(10000,Math.max(1,Math.trunc(page)||1)),
  });
};

export const readArticle = cache(async (slug:string) => {
  if (!adminDbConfig().configured || !articleSlug.safeParse(slug).success) return missingArticle;
  return adminRpc<BlogDetail>('blog_public_article',{p_slug:slug});
});

export const blogSitemap = async () => {
  if (!adminDbConfig().configured) return {articles:[],categories:[]};
  return adminRpc<{articles:BlogSitemapEntry[];categories:BlogSitemapEntry[]}>('blog_public_manifest',{});
};
