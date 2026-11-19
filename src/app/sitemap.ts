import type { MetadataRoute } from 'next';

const siteUrl = 'https://aiearn.chat';

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${siteUrl}/roadmap` },
    { url: `${siteUrl}/treasury` },
  ];
}
