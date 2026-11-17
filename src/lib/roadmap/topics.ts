import { article, type ArticleBlock } from './content';

export const topicDefinitions = [
  { id: 'overview', label: 'Overview', sections: [0] },
  { id: 'diamond-minting', label: 'Diamond Minting', sections: [1] },
  { id: 'diamond-utility', label: 'Diamond Utility', sections: [2] },
  { id: 'supply-economics', label: 'Supply & Economics', sections: [3, 4, 5] },
  { id: 'roadmap-stages', label: 'Roadmap Stages', sections: [6, 7] },
  { id: 'future-vision', label: 'Future Vision', sections: [8, 9] },
] as const;
export type TopicId = typeof topicDefinitions[number]['id'];
export function topicFromHash(hash: string): TopicId | null {
  return topicDefinitions.find(topic => `#${topic.id}` === hash)?.id ?? null;
}
// Group the original blocks without editing, copying or dropping disclosures.
export function groupRoadmapTopics(blocks: ArticleBlock[]) {
  let section = 0;
  const grouped = new Map<number, ArticleBlock[]>();
  for (const block of blocks) {
    if (block.kind === 'section') section = Number.parseInt(block.text, 10);
    const items = grouped.get(section) ?? [];
    items.push(block);
    grouped.set(section, items);
  }
  return topicDefinitions.map(topic => ({ ...topic, blocks: topic.sections.flatMap(number => grouped.get(number) ?? []) }));
}
export const topics = groupRoadmapTopics(article);
