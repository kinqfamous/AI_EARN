import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const context = process.env.CONTEXT?.trim() || process.env.AI_EARN_OPERATIONS_BUILD_CONTEXT?.trim();
  if (context && context !== 'production') {
    return { rules: { userAgent: '*', disallow: '/' } };
  }
  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/roadmap', '/careers', '/prompts', '/branding/', '/blog', '/blog/media/'],
      disallow: [
        '/api/', '/careers/workspace', '/register', '/login', '/forgot-password', '/verify-email',
        '/auth/', '/reset-password', '/dashboard', '/chat', '/deposit', '/withdraw',
        '/rewards', '/referrals', '/leaderboard', '/premium', '/settings', '/admin', '/moderator',
        '/blog/preview/',
      ],
    },
    host: 'https://aiearn.chat',
    sitemap: 'https://aiearn.chat/sitemap.xml',
  };
}
