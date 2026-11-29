'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

export function PrivateBlogImage({ id, alt, width = 600, height = 315 }:{id:string;alt:string;width?:number;height?:number}) {
  const [view, setView] = useState<{id:string;url:string|null} | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    const token = getAccessToken();
    if (!token) return () => controller.abort();
    fetch('/api/admin/blog/media/' + id, {headers:{Authorization:'Bearer ' + token},cache:'no-store',signal:controller.signal})
      .then(async result => {
        if (!result.ok || !/^image\/(webp|jpeg|png)\b/.test(result.headers.get('Content-Type') || '')) throw new Error('MEDIA_UNAVAILABLE');
        const blob = await result.blob();
        if (!controller.signal.aborted) {
          objectUrl = URL.createObjectURL(blob);
          setView({id,url:objectUrl});
        }
      }).catch(() => { if (!controller.signal.aborted) setView({id,url:null}); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [id]);
  if (view?.id !== id) return <span role="status">Loading image…</span>;
  return view.url ? <Image className="blog-inline-image" src={view.url} alt={alt} width={width} height={height} unoptimized/> : <span>Image preview unavailable.</span>;
}
