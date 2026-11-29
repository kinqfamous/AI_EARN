import type { ReactNode } from 'react';
import { BlogShell } from '@/components/blog/BlogPublic';

export default function Layout({children}:{children:ReactNode}) {
  return <BlogShell>{children}</BlogShell>;
}
