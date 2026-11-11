'use client';

import { ChevronRight, Diamond } from 'lucide-react';
import type { FreeChatUpgrade } from '@/lib/subscriptions/free-chat-upgrade';

export function FreeChatUpgradePrompt({ prompt, variant, goto }: {
  prompt: FreeChatUpgrade | null;
  variant: 'home' | 'full';
  goto: (href: string) => void;
}) {
  if (!prompt) return null;
  const daily = prompt.reason === 'daily';
  const title = daily ? (variant === 'home' ? 'Daily Free Limit Reached' : "You've Reached Your Free Chat Limit") : 'Free Reward Limit Reached';
  const description = !daily
    ? "You've reached your Free reward limit for the current rolling 30-day period. Explore paid plans to unlock additional reward opportunities."
    : variant === 'home'
      ? "You've used all your Free reward chats for today. Upgrade your plan to unlock more chats and earn additional diamonds."
      : 'Your daily Free reward chats are complete. Subscribe to unlock additional chats and increase your diamond earnings.';
  return <section className={`free-chat-upgrade free-chat-upgrade--${variant}`} aria-label={title} data-testid="free-chat-upgrade">
    <div className="free-chat-upgrade-heading"><Diamond size={18} aria-hidden="true"/><h3>{title}</h3></div>
    <p>{description}</p>
    <p className="free-chat-upgrade-usage">Free reward chats: <strong>{prompt.used} / {prompt.limit}</strong></p>
    <button type="button" className="btn btn-primary free-chat-upgrade-action" onClick={() => goto('/premium')}><Diamond size={15} aria-hidden="true"/>{variant === 'home' ? 'View Subscription Plans' : 'Explore Paid Plans'}<ChevronRight size={16} aria-hidden="true"/></button>
    {daily && <small>Or wait until your Free reward chats reset.</small>}
  </section>;
}
