export type ChatRole = 'user' | 'assistant';
export type MessageStatus = 'pending' | 'streaming' | 'complete' | 'failed' | 'stopped';

export type Conversation = {
  id: string;
  userId: string;
  title: string;
  utcDate: string;
  createdAt: string;
  updatedAt: string;
};

export type ChatMessage = {
  id: string;
  conversationId: string;
  role: ChatRole;
  content: string;
  createdAt: string;
  status: MessageStatus;
};

export type DailyChatSnapshot = {
  conversations: Conversation[];
  messages: ChatMessage[];
};

/** Local browser implementation is development-only. Replace this with authenticated Supabase storage. */
export interface ChatStorage {
  getDay(userId: string, utcDate: string): DailyChatSnapshot;
  upsertConversation(conversation: Conversation): void;
  upsertMessage(message: ChatMessage): void;
  deleteConversation(conversationId: string): void;
}
