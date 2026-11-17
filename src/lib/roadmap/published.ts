import { article, milestones, type ArticleBlock } from './content.ts';

export const featureStates = ['planned', 'in_development', 'launched', 'deprecated', 'retired'] as const;
export type FeatureState = typeof featureStates[number];
export type RoadmapDocument = {
  version: number;
  article: ArticleBlock[];
  milestones: Array<{ title: string; description: string; icon: 'foundation' | 'utility' | 'economy' | 'community' | 'chain' }>;
  facts: Array<{ key: string; title: string; status: FeatureState; terms: string[]; blocks: number[] }>;
};
const block = (prefix: string) => article.findIndex(b => typeof b.text === 'string' && b.text.startsWith(prefix));
// Existing published source, used before the database source is installed. Status
// metadata points to the original paragraphs; there is no separate AI description.
export const bundledRoadmap: RoadmapDocument = {
  version: 1, article, milestones: [...milestones], facts: [
    { key: 'foundation', title: 'AI conversations and diamonds', status: 'launched', terms: ['chat to earn','conversations','foundation'], blocks: [block('When users participate in eligible conversations')] },
    { key: 'diamond-market', title: 'Diamond Market', status: 'planned', terms: ['diamond market','marketplace','peer-to-peer'], blocks: [block('AI EARN intends to introduce a peer-to-peer Diamond Market'), block('The introduction of this feature will depend')] },
    { key: 'community-nft', title: 'Community NFT utilities', status: 'planned', terms: ['nft','community nft'], blocks: [block('NFT supply, utility and participation conditions will be announced')] },
    { key: 'on-chain-expansion', title: 'Native token and on-chain ecosystem expansion', status: 'planned', terms: ['native token','on-chain','ecosystem expansion','token vision','token'], blocks: [block('The intended concluding milestone of Phase 1'), block("The token's technical architecture")] },
    { key: 'halving', title: 'Diamond halving', status: 'planned', terms: ['halving'], blocks: [block('Halving is a planned supply-management'), block('The specific schedule, reduction rates')] },
  ],
};
export function validRoadmap(value: unknown): value is RoadmapDocument {
  if (!value || typeof value !== 'object') return false;
  const d = value as RoadmapDocument;
  if (!Number.isSafeInteger(d.version) || d.version < 1 || !Array.isArray(d.article) || !d.article.length || d.article.length > 250 || !Array.isArray(d.milestones) || d.milestones.length > 10 || !Array.isArray(d.facts) || !d.facts.length || d.facts.length > 30) return false;
  if (!d.article.every(b => b && ['section','heading','paragraph','list'].includes(b.kind) && (b.kind === 'list' ? Array.isArray(b.text) && b.text.length <= 30 && b.text.every(t => typeof t === 'string' && t.length <= 500) : typeof b.text === 'string' && b.text.length <= 2000))) return false;
  if (!d.milestones.every(m => m && typeof m.title === 'string' && m.title.length <= 100 && typeof m.description === 'string' && m.description.length <= 500 && ['foundation','utility','economy','community','chain'].includes(m.icon))) return false;
  return d.facts.every(f => f && typeof f.key === 'string' && typeof f.title === 'string' && f.title.length <= 100 && featureStates.includes(f.status) && Array.isArray(f.terms) && f.terms.length > 0 && f.terms.length <= 6 && f.terms.every(t => typeof t === 'string' && t.length >= 3 && t.length <= 60) && Array.isArray(f.blocks) && f.blocks.length > 0 && f.blocks.length <= 4 && f.blocks.every(i => Number.isSafeInteger(i) && i >= 0 && i < d.article.length));
}
const states: Record<FeatureState,string> = {
  planned: 'planned; not launched', in_development: 'in development; not launched', launched: 'launched; current eligibility and availability still apply',
  deprecated: 'deprecated; check current public rules before using', retired: 'retired; not available',
};
export function roadmapReference(d: RoadmapDocument, question: string): string {
  const query = question.toLowerCase();
  const matched = d.facts.filter(f => f.terms.some(term => query.includes(term.toLowerCase())));
  const selected = matched.length ? matched.slice(0, 2) : d.facts.slice(0, 4);
  let result = `Published roadmap v${d.version} — /roadmap. These statuses describe public development direction, not account eligibility or guaranteed delivery. Do not infer launch dates, completed milestones, earnings, token valuations, returns or airdrops.\n`;
  for (const f of selected) {
    const header = `${f.title}: ${states[f.status]}.`;
    let reference = header;
    if (f.status !== 'retired') for (const i of f.blocks.slice(0, matched.length ? 2 : 1)) {
      const text = d.article[i].text;
      // Include whole public paragraphs only. Lists/long paragraphs remain on the page.
      if (typeof text === 'string' && text.length <= 650 && result.length + reference.length + text.length + 2 <= 2100) reference += ` ${text}`;
    }
    if (result.length + reference.length + 1 <= 2200) result += `${reference}\n`;
  }
  return result;
}
