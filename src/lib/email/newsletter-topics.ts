export const newsletterTopics = ['blog', 'updates', 'offers'] as const;
export type NewsletterTopic = typeof newsletterTopics[number];

export const audienceLabels: Record<NewsletterTopic, string> = {
  blog: 'Blog articles and educational content',
  updates: 'Product updates and announcements',
  offers: 'Promotions and special offers',
};

export function parseTopics(value: unknown): NewsletterTopic[] | null {
  if (!Array.isArray(value) || value.length > newsletterTopics.length ||
    value.some(topic => !newsletterTopics.includes(topic))) return null;
  return Array.from(new Set(value)) as NewsletterTopic[];
}
