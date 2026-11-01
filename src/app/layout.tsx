import type { Metadata } from 'next';
import { App } from '@/components/App';
import './globals.css';

const title = 'AI EARN — Chat, Earn & Redeem Rewards';
const description = 'Chat with AI, earn diamonds through eligible conversations, and redeem rewards in Solana USDC.';

export const metadata: Metadata = {
  metadataBase: new URL('https://aiearn.chat'),
  title,
  description,
  icons: {
    icon: [{ url: '/icon', type: 'image/png', sizes: '64x64' }],
    apple: [{ url: '/apple-icon', type: 'image/png', sizes: '180x180' }],
  },
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    url: 'https://aiearn.chat/',
    siteName: 'AI EARN',
    title,
    description,
    locale: 'en_US',
    images: [{
      url: '/opengraph-image',
      width: 1200,
      height: 630,
      alt: 'AI EARN — Chat. Earn Diamonds. Redeem Rewards.',
    }],
  },
  twitter: {
    card: 'summary_large_image',
    title,
    description,
    images: ['/opengraph-image'],
  },
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body><App/>{children}</body></html>; }
