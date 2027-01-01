import { NextIntlClientProvider } from "next-intl";
import { useEffect, useState } from "react";
import { loadLocaleFonts, loadWebFonts } from "@/app/fonts";
import { HostPickerProvider } from "@/components/ide/connection/host-picker";
import { IdeShell } from "@/components/ide/ide-shell";
import { HostSetup } from "@/components/ide/settings/host-setup";
import { ThemeProvider } from "@/components/theme-provider";
import {
  type AppLocale,
  DEFAULT_LOCALE,
  normalizeLocalePreference,
} from "@/i18n/config";
import { loadMessages, type Messages } from "@/i18n/messages";
import { getDesktopApi } from "@/lib/electron";
import { useUiStore } from "@/lib/ui-store";
import { useIdeStore } from "./components/ide/ide-store";

export const App = () => {
  const setup = getDesktopApi()?.hostMode === "setup";
  const savedLocale = useIdeStore((s) => s.settings.locale);
  const locale = setup
    ? normalizeLocalePreference(navigator.language)
    : savedLocale;

  const [loadedMessages, setLoadedMessages] = useState<{
    locale: AppLocale;
    messages: Messages;
  } | null>(null);

  useEffect(() => {
    loadWebFonts();
  }, []);

  // Overlap persisted workspace hydration with locale message loading so the
  // IDE does not wait for messages before reading the selected Host catalog.
  useEffect(() => {
    if (!setup) void useIdeStore.getState().hydrate();
    useUiStore.getState().hydrateUi();
  }, [setup]);

  useEffect(() => {
    loadLocaleFonts(locale);
  }, [locale]);

  useEffect(() => {
    let cancelled = false;

    void loadMessages(locale)
      .then((messages) => ({ locale, messages }))
      .catch(async () => ({
        locale: DEFAULT_LOCALE,
        messages: await loadMessages(DEFAULT_LOCALE),
      }))
      .then((loadedLocale) => {
        if (!cancelled) {
          setLoadedMessages(loadedLocale);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [locale]);

  useEffect(() => {
    if (loadedMessages) {
      document.documentElement.lang = loadedMessages.locale;
    }
  }, [loadedMessages]);

  if (!loadedMessages) {
    return null;
  }

  return (
    <NextIntlClientProvider
      locale={loadedMessages.locale}
      messages={loadedMessages.messages}
      timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone}
    >
      <ThemeProvider
        attribute="class"
        defaultTheme="dark"
        disableTransitionOnChange
        enableSystem
        storageKey="dream-theme"
      >
        <HostPickerProvider>
          {setup ? <HostSetup /> : <IdeShell />}
        </HostPickerProvider>
      </ThemeProvider>
    </NextIntlClientProvider>
  );
};
