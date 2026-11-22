import { PromptLibrary } from '@/components/prompts/PromptLibrary';
import { catalogForPage, libraryDescription, options, promptMetadata, type PromptSearch } from '@/lib/prompts/page';
import { libraryEnabled } from '@/lib/prompts/server';

export async function generateMetadata({searchParams}:{searchParams:PromptSearch}) {
  const {query,offset}=options(searchParams);
  return promptMetadata('/prompts','Prompt Library',libraryDescription,libraryEnabled()&&!query&&!offset);
}
export default async function Prompts({searchParams}:{searchParams:PromptSearch}) {
  const filters=options(searchParams);
  return <PromptLibrary {...await catalogForPage(filters)} {...filters}/>;
}
