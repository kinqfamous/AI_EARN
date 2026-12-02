import { libraryEnabled } from '@/lib/prompts/server';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Script from 'next/script';
import { googleAuthConfig, googleAuthConfigStatus } from '@/lib/supabase/google-config';
import { App } from '@/components/App';
import { THEME_STORAGE_KEY } from '@/lib/theme';
import './globals.css';
import './blog/blog.css';
import './account-overview.css';
import '@/components/careers/careers.css';

const title = 'AI EARN – AI-Powered Rewards Ecosystem';
const description = 'Explore AI chat, prompt suggestions and career tools. Eligible AI conversations can earn rewards, with USDC redemption on Solana subject to withdrawal requirements.';

export const metadata: Metadata = {
  metadataBase: new URL('https://aiearn.chat'),
  title,
  description,
  icons: {
    icon: [{ url: '/favicon.ico', type: 'image/x-icon', sizes: '48x48' }],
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
      alt: 'AI EARN — Chat with AI. Earn Rewards.',
    }],
  },
  twitter: {
    card: 'summary_large_image',
    title,
    description,
    images: ['/opengraph-image'],
  },
};
let googleAuthConfigDiagnosticLogged = false;
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const savedTheme = cookies().get(THEME_STORAGE_KEY)?.value;
  const googleConfig = googleAuthConfig();
  const googleConfigStatus = googleAuthConfigStatus();
  if (!googleConfigStatus.enabled && !googleAuthConfigDiagnosticLogged) {
    console.warn('[google-auth-config]', {
      ...googleConfigStatus,
      deploymentContext: process.env.CONTEXT?.trim() || process.env.NODE_ENV || 'unknown',
      branch: process.env.BRANCH?.trim() || 'unknown',
    });
    googleAuthConfigDiagnosticLogged = true;
  }
  const themeInitScript = `try{var root=document.documentElement;root.classList.add('theme-initializing');var saved=localStorage.getItem('${THEME_STORAGE_KEY}');if(saved==='dark'||saved==='light'){root.classList.toggle('dark-mode',saved==='dark');document.cookie='${THEME_STORAGE_KEY}='+saved+'; Path=/; Max-Age=31536000; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'')}}catch(e){}`;
  return <html lang="en" className={savedTheme === 'dark' ? 'dark-mode' : undefined} suppressHydrationWarning>
    <head>
      <Script id="aiearn-theme-init" strategy="beforeInteractive">{themeInitScript}</Script>
    </head>
    <body><App promptLibraryEnabled={libraryEnabled()} googlePrivacyPolicyUrl={googleConfig?.privacyPolicyUrl}>{children}</App></body>
  </html>;
}
