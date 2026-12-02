'use client';

import { ChevronRight, Diamond } from 'lucide-react';
import type { FreeChatUpgrade } from '@/lib/subscriptions/free-chat-upgrade';

export function FreeChatUpgradePrompt({ prompt, variant, goto }: {
  prompt: FreeChatUpgrade | null;
  variant: 'home' | 'full';
  goto: (href: string) => void;
}) {
  if (!prompt) return null;
  const title = prompt.reason === 'reward' ? 'Eligible Chat Rewards Exhausted' : variant === 'home' ? 'Daily Free Limit Reached' : "You've Reached Your Free Chat Limit";
  const description = prompt.reason === 'reward'
    ? 'New chats pause when no eligible Diamond reward opportunity remains. Earlier rewards may leave the rolling 30-day window and restore eligibility.'
    : variant === 'home'
      ? "You've used all your Free combined chat-and-reward opportunities for today. Upgrade your plan to unlock more eligible chats."
      : 'Your daily Free combined chat-and-reward allowance is complete. Subscribe to unlock additional eligible chats.';
  return <section className={`free-chat-upgrade free-chat-upgrade--${variant}`} aria-label={title} data-testid="free-chat-upgrade">
    <div className="free-chat-upgrade-heading"><Diamond size={18} aria-hidden="true"/><h3>{title}</h3></div>
    <p>{description}</p>
    <p className="free-chat-upgrade-usage">Free chats used: <strong>{prompt.used} / {prompt.limit}</strong></p>
    <button type="button" className="btn btn-primary free-chat-upgrade-action" onClick={() => goto('/premium')}><Diamond size={15} aria-hidden="true"/>{variant === 'home' ? 'View Subscription Plans' : 'Explore Paid Plans'}<ChevronRight size={16} aria-hidden="true"/></button>
    <small>{prompt.reason === 'reward' && prompt.nextEligibleAt ? `Estimated next eligibility: ${new Date(prompt.nextEligibleAt).toLocaleString()}.` : 'Your daily combined allowance resets at 00:00 UTC.'}</small>
  </section>;
}
