// @ts-check
// The main process keeps one theme for the desktop across Host switches.
// Validation, defaults and the window background are defined in
// @dream/desktop-shared/theme-preferences.js.
import {
  DEFAULT_THEME_PREFERENCES,
  isAccentColor,
  isBaseColor,
  isThemePreference,
  normalizeThemePreferences,
  windowBackground,
} from "@dream/desktop-shared/theme-preferences.js";

/** @typedef {import("@dream/desktop-shared/theme-preferences.js").ThemePreferences} ThemePreferences */

/**
 * @param {object} options
 * @param {() => unknown} options.load Reads the saved preferences.
 * @param {(preferences: ThemePreferences) => void} options.save Writes them.
 */
export const createThemeStore = ({ load, save }) => {
  /** @type {ThemePreferences | null} */
  let preferences = null;

  /** @returns {ThemePreferences} */
  const get = () => {
    if (preferences) return preferences;
    try {
      preferences = normalizeThemePreferences(load());
      return preferences;
    } catch {
      // Leave the cache empty so the next read retries.
      return { ...DEFAULT_THEME_PREFERENCES };
    }
  };

  return {
    get,
    reset: () => {
      preferences = null;
    },

    /**
     * Changes the given preferences and saves them. A value that is not
     * valid leaves its preference as it is.
     * @param {{ theme?: unknown, baseColor?: unknown, accentColor?: unknown }} change
     * @returns {ThemePreferences}
     */
    update: ({ accentColor, baseColor, theme }) => {
      const current = get();
      preferences = {
        accentColor: isAccentColor(accentColor)
          ? accentColor
          : current.accentColor,
        baseColor: isBaseColor(baseColor) ? baseColor : current.baseColor,
        theme: isThemePreference(theme) ? theme : current.theme,
      };
      save(preferences);
      return preferences;
    },

    /**
     * The window's background for the current preferences.
     * @param {boolean} systemPrefersDark
     */
    windowBackground: (systemPrefersDark) =>
      windowBackground(get(), systemPrefersDark),
  };
};
