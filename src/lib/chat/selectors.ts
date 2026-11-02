import type { ChatMessage } from './types';

export function messagesForConversation(messages: readonly ChatMessage[], conversationId: string | null): ChatMessage[] {
  return conversationId ? messages.filter((message) => message.conversationId === conversationId) : [];
}

export function latestTwoMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.slice(-2);
}

export function contextForChatRequest(messages: readonly ChatMessage[], userMessageId: string, maxMessages = 16, maxChars = 12_000) {
  const userIndex = messages.findIndex((message) => message.id === userMessageId);
  if (userIndex < 0) return [];
  const context = messages.slice(0, userIndex + 1)
    .filter((message) => message.status === 'complete' || message.id === userMessageId)
    .map(({ role, content }) => ({ role, content }));
  let bounded = context.slice(-maxMessages);
  while (bounded.length > 1 && bounded.reduce((total, message) => total + message.content.length, 0) > maxChars) bounded = bounded.slice(1);
  return bounded;
}

export function completedPromptCount(messages: readonly ChatMessage[]): number {
  return messages.filter((message) => message.role === 'user' && message.status === 'complete').length;
}
