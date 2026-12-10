'use client';

import { useEffect, useState } from 'react';

export function BlogViews({ articleId, initialViews = 0 }: { articleId: string; initialViews?: number }) {
  const [views, setViews] = useState<number>(initialViews);
  useEffect(() => {
    let active = true;
    const url = '/api/blog/views?article=' + encodeURIComponent(articleId);
    void fetch(url, { credentials: 'same-origin', cache: 'no-store' })
      .then(response => response.ok ? fetch(url, { method: 'POST', credentials: 'same-origin', cache: 'no-store' }) : null)
      .then(async response => {
      if (!response) return;
      if (!response.ok) return;
      const result = await response.json() as { views?: unknown };
      if (active && typeof result.views === 'number' && Number.isSafeInteger(result.views) && result.views >= 0) setViews(result.views);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [articleId]);
  return <span aria-label={`${views} views`}>{views} views</span>;
}
