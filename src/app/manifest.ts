import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'AI EARN',
    short_name: 'AI EARN',
    description: 'Chat with AI, earn diamonds through eligible conversations, and redeem rewards.',
    start_url: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#ffc400',
    icons: [{ src: '/branding/ai-earn-logo.png', sizes: 'any', type: 'image/png' }],
  };
}
