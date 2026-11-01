import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/register', '/login', '/forgot-password', '/verify-email', '/branding/'],
      disallow: ['/api/', '/dashboard', '/chat', '/deposit', '/withdraw', '/rewards', '/referrals', '/leaderboard', '/premium', '/settings', '/admin', '/moderator'],
    },
    host: 'https://aiearn.chat',
  };
}
