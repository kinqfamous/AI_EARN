export const feedbackCategories = ['experience', 'suggestion', 'issue'] as const;
export type FeedbackCategory = typeof feedbackCategories[number];
export type FeedbackInput = {
  requestKey: string;
  category: FeedbackCategory;
  title: string | null;
  description: string;
  rating: number | null;
  affectedArea: string | null;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const areas = new Set(['Chat', 'Withdrawals', 'Subscriptions', 'Earn More', 'Account']);
const clean = (value: string) => value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
const chars = (value: string) => Array.from(value).length;

export function validateFeedbackInput(value: unknown): FeedbackInput | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (typeof row.requestKey !== 'string' || !uuid.test(row.requestKey) || !feedbackCategories.includes(row.category as FeedbackCategory) || typeof row.description !== 'string' || row.description.length > 3000) return null;
  const category = row.category as FeedbackCategory;
  const description = clean(row.description);
  const title = row.title === undefined || row.title === null || row.title === '' ? null : typeof row.title === 'string' ? clean(row.title) : undefined;
  const rating = row.rating === undefined || row.rating === null ? null : row.rating;
  const affectedArea = row.affectedArea === undefined || row.affectedArea === null || row.affectedArea === '' ? null : row.affectedArea;
  if (title === undefined || (title !== null && (chars(title) < 1 || chars(title) > 120)) || chars(description) < 1 || chars(description) > 1500) return null;
  if (category === 'experience' && (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5 || chars(description) < 20 || title !== null || affectedArea !== null)) return null;
  if (category === 'suggestion' && (rating !== null || affectedArea !== null)) return null;
  if (category === 'issue' && (rating !== null || title === null || !areas.has(String(affectedArea)) && affectedArea !== null)) return null;
  return { requestKey: row.requestKey, category, title, description, rating: rating as number | null, affectedArea: affectedArea as string | null };
}
