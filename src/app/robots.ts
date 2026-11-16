import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  if (process.env.CONTEXT && process.env.CONTEXT !== 'production') {
    return { rules: { userAgent: '*', disallow: '/' } };
  }
  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/register', '/login', '/forgot-password', '/verify-email', '/branding/', '/roadmap'],
      disallow: ['/api/', '/dashboard', '/chat', '/deposit', '/withdraw', '/rewards', '/referrals', '/leaderboard', '/premium', '/settings', '/admin', '/moderator'],
    },
    host: 'https://aiearn.chat',
  };
}
