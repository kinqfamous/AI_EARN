import type { ChatMessage } from './types';

export function messagesForConversation(messages: readonly ChatMessage[], conversationId: string | null): ChatMessage[] {
  return conversationId ? messages.filter((message) => message.conversationId === conversationId) : [];
}

export function latestTwoMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.slice(-2);
}

export function completedPromptCount(messages: readonly ChatMessage[]): number {
  return messages.filter((message) => message.role === 'user' && message.status === 'complete').length;
}
