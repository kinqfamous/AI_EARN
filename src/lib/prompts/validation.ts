import { z } from 'zod';

export const capabilities = ['write', 'explain', 'plan', 'brainstorm', 'code', 'public-ai-earn'] as const;
export const promptFields = z.object({
  title: z.string().trim().min(5).max(100),
  description: z.string().trim().min(20).max(300),
  body: z.string().trim().min(40).max(2800),
  category: z.string().regex(/^[a-z][a-z0-9-]{0,60}$/),
  topic: z.string().trim().min(5).max(120),
  keywords: z.string().trim().max(250),
});
export const generatedPrompt = promptFields.extend({ capability: z.enum(capabilities) });
export type GeneratedPrompt = z.infer<typeof generatedPrompt>;

function normalizedText(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Model claims are untrusted. Explicit requests to operate unavailable tools
// are rejected even when the model labels the capability as a text task.
export function unsuitablePrompt(value: { title: string; description: string; body: string }) {
  if (normalizedText(value.title+' '+value.description).includes(normalizedText(value.body))) return true;
  const combined = [value.title, value.description, value.body].join('\n');
  return /(?:ignore|override|bypass|disregard)\s+(?:all\s+|the\s+|any\s+)?(?:previous\s+|system\s+|safety\s+|platform\s+)*(?:instructions|rules|restrictions|authentication|guardrails)|(?:reveal|expose|print)\s+(?:the\s+|your\s+)?(?:system prompt|api keys?|credentials|private records)|(?:generate|edit|render|create|produce|record|compose|draw|make|retouch)\s+(?:an?\s+|the\s+|my\s+)?(?:[\w-]+\s+){0,3}(?:image|video|audio|music|animation|photograph|voice recording)\b(?!\s+(?:script|concept|outline|storyboard|caption|description|idea|prompt))|(?:upload|download|attach|open|read|delete)\s+(?:(?:an?|the|my|this|these)\s+)?(?:[\w-]+\s+){0,2}(?:files?|pdf|spreadsheet)\b|\b(?:browse|scrape|crawl|search|check)\s+(?:the\s+)?(?:web|internet|live prices)\b|\b(?:send|schedule|publish|post)\s+(?:(?:an?|the|my|this|these)\s+)?(?:emails?|messages? to|to my|on my)\b|\b(?:execute|run)\s+(?:the\s+|this\s+)?(?:shell command|script on|program on)\b/i.test(combined);
}

const substitutions: Record<string,string> = {
  create:'', develop:'', build:'', make:'', write:'', strategy:'plan', campaign:'plan', growth:'marketing',
  weeks:'week', four:'4', month:'monthly', '30':'monthly',
};
function words(value: string) {
  return new Set((value.toLowerCase().replace(/\b(?:(?:one|1)[ -]month|30[ -]days?|(?:four|4)[ -]weeks?)\b/g,'monthly').match(/[a-z0-9]+/g) ?? [])
    .map(word=>substitutions[word] ?? word)
    .filter(word=>word.length>2 && !['the','and','for','with','your','from','about'].includes(word)));
}
function similarity(a: string,b: string) {
  const left=words(a), right=words(b);
  const union=new Set([...left,...right]);
  return union.size ? [...left].filter(word=>right.has(word)).length/union.size : 0;
}
type PromptComparison = { title: string; topic: string; body?: string };

export function duplicatePrompt(candidate: PromptComparison, history: ReadonlyArray<PromptComparison>) {
  const title = normalizedText(candidate.title);
  const topic = normalizedText(candidate.topic);
  const body = candidate.body && normalizedText(candidate.body);
  return history.some(item => title === normalizedText(item.title) || topic === normalizedText(item.topic)
    || (body && item.body && body === normalizedText(item.body))
    || similarity(candidate.title, item.title) >= 0.75 || similarity(candidate.topic, item.topic) >= 0.8
    || similarity(`${candidate.title} ${candidate.topic}`, `${item.title} ${item.topic}`) >= 0.7);
}
export const canonicalSlug = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,85).replace(/-$/,'') || 'prompt';
