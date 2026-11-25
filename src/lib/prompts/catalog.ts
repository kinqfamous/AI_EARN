export const PROMPT_PAGE_SIZE = 15;
export const PROMPT_MAX_OFFSET = 2147483640;

export const initialCategories = [
  { slug: 'business', name: 'Business' }, { slug: 'education', name: 'Education' },
  { slug: 'career', name: 'Career' }, { slug: 'creativity', name: 'Creativity' },
];

export type PromptCard = {
  id: string; slug: string; title: string; description: string; category: string;
  featured: boolean; publishedAt: string; updatedAt: string; indexable: boolean;
};
export type PromptCatalog = {
  items: PromptCard[]; categories: { slug: string; name: string }[]; picks: PromptCard[];
  trending: PromptCard[]; announcement: PromptCard | null; page: number; perPage: number; hasNext: boolean;
};
export type PromptAccount = { paid: boolean; paidUntil?: string | null; limit: number; day: string; unlocked: string[]; favorites: PromptCard[] };
