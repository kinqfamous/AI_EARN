import { notFound } from 'next/navigation';
import { PromptLibrary } from '@/components/prompts/PromptLibrary';
import { catalogForPage, options, promptMetadata, type PromptSearch } from '@/lib/prompts/page';

type Props={params:{slug:string};searchParams:PromptSearch};
export async function generateMetadata({params,searchParams}:Props) {
  const filters=options(searchParams);
  const {catalog,category,selected,unavailable}=await catalogForPage({...filters,slug:params.slug});
  const name=catalog.categories.find(item=>item.slug===category)?.name;
  if (name) return promptMetadata('/prompts/'+params.slug,`${name} AI Prompts`,
    `Explore practical ${name.toLowerCase()} prompts from AI EARN. Discover ideas and use them in AI chat.`,!unavailable&&!filters.query&&!filters.offset);
  if (selected) return promptMetadata('/prompts/'+selected.slug,selected.title,selected.description,selected.indexable&&!filters.query&&!filters.offset);
  return promptMetadata('/prompts/'+params.slug,'Prompt Preview','Explore the AI EARN Prompt Library.',false);
}
export default async function PromptPreview({params,searchParams}:Props) {
  const filters=options(searchParams);
  const page=await catalogForPage({...filters,slug:params.slug});
  if (!page.category&&!page.selected&&!page.unavailable) notFound();
  return <PromptLibrary {...page} {...filters}/>;
}
