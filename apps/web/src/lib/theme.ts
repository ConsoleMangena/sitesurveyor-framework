export type ThemeMode = "light" | "dark"

export const THEME_STORAGE_KEY = "sitesurveyor-theme"

/** Fired on `window` whenever the theme is applied, so same-tab listeners (the
 * `storage` event does not fire in the tab that changed it) can react. */
export const THEME_EVENT = "sitesurveyor:theme"

export function getStoredTheme(): ThemeMode | null {
  const value =
    typeof localStorage === "undefined" ? null : localStorage.getItem(THEME_STORAGE_KEY)
  return value === "light" || value === "dark" ? value : null
}

export function getSystemTheme(): ThemeMode {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
}

export function resolveTheme(): ThemeMode {
  return getStoredTheme() ?? "light"
}

/** Applies the theme to <html> (class + data attribute + theme-color meta). */
export function applyTheme(theme: ThemeMode): void {
  const root = document.documentElement
  root.classList.toggle("dark", theme === "dark")
  root.setAttribute("data-theme", theme)
  root.style.colorScheme = theme
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) {
    meta.setAttribute("content", theme === "dark" ? "#0d0f0e" : "#d92d20")
  }
  window.dispatchEvent(new CustomEvent<ThemeMode>(THEME_EVENT, { detail: theme }))
}

/** Persists the choice and applies it immediately. */
export function setTheme(theme: ThemeMode): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme)
  } catch {
    // Storage may be unavailable (private mode etc.); still apply the theme.
  }
  applyTheme(theme)
}

/** Initializes the theme pre-render; safe to call multiple times. Every window
 * (the desktop app opens the Sandbox in its own webview) re-applies the theme
 * when another window changes it — the `storage` event crosses windows of
 * the same origin, and without this the second window's <html> keeps the
 * class it booted with while its React state says otherwise. */
export function initTheme(): void {
  applyTheme(resolveTheme())
  window.addEventListener("storage", (event) => {
    if (event.key === THEME_STORAGE_KEY) applyTheme(resolveTheme())
  })
}