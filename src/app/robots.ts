import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  if (process.env.CONTEXT && process.env.CONTEXT !== 'production') {
    return { rules: { userAgent: '*', disallow: '/' } };
  }
  return {
    rules: {
      userAgent: '*',
      allow: ['/roadmap', '/treasury', '/branding/'],
      disallow: [
        '/api/', '/register', '/login', '/forgot-password', '/verify-email',
        '/auth/', '/reset-password', '/dashboard', '/chat', '/deposit', '/withdraw',
        '/rewards', '/referrals', '/leaderboard', '/premium', '/settings', '/admin', '/moderator',
      ],
    },
    host: 'https://aiearn.chat',
    sitemap: 'https://aiearn.chat/sitemap.xml',
  };
}
