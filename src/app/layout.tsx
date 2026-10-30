import type { Metadata } from 'next';
import { App } from '@/components/App';
import './globals.css';
export const metadata: Metadata = { title: 'AI EARN — Chat. Earn Diamonds. Redeem Rewards.', description: 'Chat with AI. Earn Diamonds. Explore rewards.' };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body><App/>{children}</body></html>; }
