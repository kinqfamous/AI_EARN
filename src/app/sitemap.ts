import type { MetadataRoute } from 'next';

const siteUrl = 'https://aiearn.chat';

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: siteUrl },
    { url: `${siteUrl}/roadmap` },
  ];
}
