export type CommentStatus = 'pending' | 'approved' | 'rejected' | 'hidden' | 'deleted';
export type BlogComment = {
  id: string;
  parentId: string | null;
  username: string;
  body: string;
  status: CommentStatus;
  official: boolean;
  createdAt: string;
  edited: boolean;
  own: boolean;
  replies: number;
};
export type EngagementCounts = {
  likes: number;
  comments: number;
  likesEnabled: boolean;
  commentsEnabled: boolean;
};
export type EngagementPage = EngagementCounts & {
  liked: boolean;
  commentsPage: BlogComment[];
  pending: BlogComment[];
  hasMore: boolean;
};
export type BlogModerationSettings = {
  moderation: 'manual' | 'automatic';
  comments_enabled: boolean;
  likes_enabled: boolean;
};
export type ModerationRow = {
  id: string;
  article_id: string;
  user_id: string;
  parent_id: string | null;
  username: string | null;
  article: string;
  status: CommentStatus;
  body: string;
  created_at: string;
  official: boolean;
  restricted: boolean;
  reports: string[];
};
export type ModerationPage = { rows: ModerationRow[]; hasMore: boolean; settings: BlogModerationSettings };

export const engagementMessages: Record<string,string> = {
  BLOG_SIGN_IN: 'Sign in with a verified account to continue.',
  BLOG_ACCOUNT_RESTRICTED: 'This account cannot interact with blog posts.',
  BLOG_LIKES_DISABLED: 'Likes are disabled for this article.',
  BLOG_COMMENTS_DISABLED: 'New comments and replies are disabled for this article.',
  BLOG_COMMENT_RESTRICTED: 'This account is restricted from commenting on the blog.',
  BLOG_INVALID_COMMENT: 'Enter 2 to 2,500 characters and include no more than three links.',
  BLOG_INVALID_REPORT: 'Enter a reason between 3 and 350 characters.',
  BLOG_INVALID_PARENT: 'Replies are only available on approved top-level comments.',
  BLOG_DUPLICATE_COMMENT: 'You have already posted that comment in this thread.',
  BLOG_RATE_LIMITED: 'You’ve made too many requests. Please try again later.',
  BLOG_NOT_FOUND: 'This article or comment is no longer available.',
  BLOG_ADMIN_REQUIRED: 'Blog moderation requires a super-admin session with MFA.',
  BLOG_REASON_REQUIRED: 'Provide an audit reason between 8 and 250 characters.',
  BLOG_SELF_MODERATION: 'You cannot approve or restore your own comment.',
  BLOG_MODERATION_CONFLICT: 'The comment status has changed. Reload and try again.',
  BLOG_BAD_REQUEST: 'Check the entered values and try again.',
};
