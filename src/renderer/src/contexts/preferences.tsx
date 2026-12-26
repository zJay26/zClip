import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react'

/** The theme actually painted. */
export type AppTheme = 'dark' | 'light'
/** What the user picked; 'system' follows the OS setting. */
export type ThemePreference = AppTheme | 'system'
export type AppLanguage = 'zh-CN' | 'en'

interface StoredPreferences {
  theme: ThemePreference
  language: AppLanguage
}

interface PreferencesContextValue {
  /** Resolved theme, never 'system'. */
  theme: AppTheme
  themePreference: ThemePreference
  language: AppLanguage
  setTheme: (theme: ThemePreference) => void
  setLanguage: (language: AppLanguage) => void
  toggleTheme: () => void
  toggleLanguage: () => void
  t: (chinese: string, english: string) => string
}

const STORAGE_KEY = 'zclip.ui.preferences.v1'
const DEFAULT_PREFERENCES: StoredPreferences = {
  theme: 'dark',
  language: 'zh-CN'
}
const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)'

let activeLanguage: AppLanguage = DEFAULT_PREFERENCES.language

function readPreferences(): StoredPreferences {
  if (typeof window === 'undefined') return DEFAULT_PREFERENCES
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') as Partial<StoredPreferences>
    return {
      theme: value.theme === 'light' || value.theme === 'dark' || value.theme === 'system'
        ? value.theme
        : DEFAULT_PREFERENCES.theme,
      language: value.language === 'en' || value.language === 'zh-CN'
        ? value.language
        : DEFAULT_PREFERENCES.language
    }
  } catch {
    return DEFAULT_PREFERENCES
  }
}

function readSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  return window.matchMedia(SYSTEM_DARK_QUERY).matches
}

export function translate(chinese: string, english: string): string {
  return activeLanguage === 'en' ? english : chinese
}

const PreferencesContext = createContext<PreferencesContextValue>({
  theme: 'dark',
  themePreference: DEFAULT_PREFERENCES.theme,
  language: DEFAULT_PREFERENCES.language,
  setTheme: () => {},
  setLanguage: () => {},
  toggleTheme: () => {},
  toggleLanguage: () => {},
  t: (chinese) => chinese
})

export const PreferencesProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  const [preferences, setPreferences] = useState<StoredPreferences>(readPreferences)
  const [systemDark, setSystemDark] = useState(readSystemDark)
  activeLanguage = preferences.language
  const theme: AppTheme = preferences.theme === 'system' ? (systemDark ? 'dark' : 'light') : preferences.theme

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(SYSTEM_DARK_QUERY)
    const update = (): void => setSystemDark(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = theme
    root.classList.toggle('dark', theme === 'dark')
    root.style.colorScheme = theme
    root.lang = preferences.language
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences))
    } catch {
      // Preference persistence is best-effort; the controls should still work.
    }
  }, [preferences, theme])

  // Keep the native window chrome (caption buttons, background) in step.
  useEffect(() => {
    window.api?.setWindowTheme?.(preferences.theme)
  }, [preferences.theme])

  const setTheme = useCallback((next: ThemePreference) => {
    setPreferences((current) => ({ ...current, theme: next }))
  }, [])

  const setLanguage = useCallback((next: AppLanguage) => {
    setPreferences((current) => ({ ...current, language: next }))
  }, [])

  useLayoutEffect(() => {
    void window.api?.setLanguage?.(preferences.language).catch((error) => console.warn('Menu language update failed:', error))
  }, [preferences.language])

  const toggleTheme = useCallback(() => {
    setPreferences((current) => {
      const resolved = current.theme === 'system' ? (readSystemDark() ? 'dark' : 'light') : current.theme
      return { ...current, theme: resolved === 'dark' ? 'light' : 'dark' }
    })
  }, [])

  const toggleLanguage = useCallback(() => {
    setPreferences((current) => ({
      ...current,
      language: current.language === 'zh-CN' ? 'en' : 'zh-CN'
    }))
  }, [])

  const t = useCallback(
    (chinese: string, english: string) => preferences.language === 'en' ? english : chinese,
    [preferences.language]
  )

  const value = useMemo<PreferencesContextValue>(() => ({
    theme,
    themePreference: preferences.theme,
    language: preferences.language,
    setTheme,
    setLanguage,
    toggleTheme,
    toggleLanguage,
    t
  }), [preferences, setLanguage, setTheme, t, theme, toggleLanguage, toggleTheme])

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>
}

export function usePreferences(): PreferencesContextValue {
  return useContext(PreferencesContext)
}
