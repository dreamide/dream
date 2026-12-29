import { NextIntlClientProvider } from "next-intl";
import { useEffect, useState } from "react";
import { loadLocaleFonts, loadWebFonts } from "@/app/fonts";
import { IdeShell } from "@/components/ide/ide-shell";
import { ThemeProvider } from "@/components/theme-provider";
import { type AppLocale, DEFAULT_LOCALE } from "@/i18n/config";
import { loadMessages, type Messages } from "@/i18n/messages";
import { useUiStore } from "@/lib/ui-store";
import { useIdeStore } from "./components/ide/ide-store";

export const App = () => {
  const locale = useIdeStore((s) => s.settings.locale);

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
    void useIdeStore.getState().hydrate();
    useUiStore.getState().hydrateUi();
  }, []);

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
        <IdeShell />
      </ThemeProvider>
    </NextIntlClientProvider>
  );
};
