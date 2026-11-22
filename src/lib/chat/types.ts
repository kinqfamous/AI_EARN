export type ChatRole = 'user' | 'assistant';
export type MessageStatus = 'pending' | 'streaming' | 'complete' | 'failed' | 'stopped';

export type Conversation = {
  id: string;
  userId: string;
  title: string;
  utcDate: string;
  createdAt: string;
  updatedAt: string;
  source?: 'verified' | 'unverified' | 'legacy' | 'draft';
};

export type ChatMessage = {
  id: string;
  conversationId: string;
  role: ChatRole;
  content: string;
  createdAt: string;
  status: MessageStatus;
  promptLaunchId?: string;
  assistantMessageId?: string;
};

export type DailyChatSnapshot = {
  conversations: Conversation[];
  messages: ChatMessage[];
  legacyImportComplete?: boolean;
};

/** Browser cache for the authenticated server-side conversation store. */
export interface ChatStorage {
  getDay(userId: string, utcDate: string): DailyChatSnapshot;
  getRecent(userId: string): DailyChatSnapshot;
  upsertConversation(conversation: Conversation): void;
  upsertMessage(message: ChatMessage): void;
  deleteConversation(conversationId: string): void;
}
