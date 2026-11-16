'use client';
import { useEffect } from 'react';
// RootLayout restores the existing cookie/local preference before first paint.
// The established guest fallback is light. No account APIs are needed.
export function RoadmapTheme() {
  useEffect(() => { document.documentElement.classList.remove('theme-initializing'); }, []);
  return null;
}
