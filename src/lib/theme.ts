export const THEME_STORAGE_KEY = 'aiearn-theme';

export type AppTheme = 'light' | 'dark';

/** Keep the browser preference and the server-readable first-paint value in sync. */
export function persistThemePreference(theme: AppTheme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // The cookie still lets the server render the selected theme when storage is blocked.
  }

  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${THEME_STORAGE_KEY}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  } catch {
    // The in-memory theme remains usable when cookies are blocked.
  }
}
