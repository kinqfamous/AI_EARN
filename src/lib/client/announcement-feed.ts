import type { Notification } from '@/components/NotificationBell';

let announcements: Notification[] = [];
const listeners = new Set<(items: Notification[]) => void>();

export function getAnnouncementFeed() { return announcements; }
export function publishAnnouncementFeed(items: Notification[]) {
  announcements = items;
  listeners.forEach((listener) => listener(announcements));
}
export function subscribeAnnouncementFeed(listener: (items: Notification[]) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function markAnnouncementReadInFeed(id: string) {
  publishAnnouncementFeed(announcements.map((item) => item.id === id ? { ...item, read_at: item.read_at || new Date().toISOString() } : item));
}
