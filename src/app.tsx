import { NextIntlClientProvider } from "next-intl";
import { useEffect, useState } from "react";
import { loadLocaleFonts, loadWebFonts } from "@/app/fonts";
import { IdeShell } from "@/components/ide/ide-shell";
import { RelayLoginScreen } from "@/components/remote/relay-login-screen";
import { ThemeProvider } from "@/components/theme-provider";
import { type AppLocale, DEFAULT_LOCALE } from "@/i18n/config";
import { loadMessages, type Messages } from "@/i18n/messages";
import { getClientPlatform } from "@/lib/connections/platform";
import { useWebRelay, webRelay } from "@/lib/connections/relay-web";
import { useUiStore } from "@/lib/ui-store";
import { useIdeStore } from "./components/ide/ide-store";

/**
 * In a browser, show the Relay sign-in / device-approval / machine-picker
 * screen until signed in with an online machine selected. Desktop never gates.
 */
const useNeedsWebRelayGate = () => {
  const platform = getClientPlatform();
  const relay = useWebRelay();
  useEffect(() => {
    if (platform.kind === "web") {
      void webRelay.bootstrap();
    }
  }, [platform.kind]);
  if (platform.kind !== "web") return false;
  if (
    typeof window !== "undefined" &&
    window.location.pathname.startsWith("/device")
  ) {
    return true;
  }
  if (relay.phase !== "signed_in") return true;
  const selected = relay.machines.find(
    (m) => m.id === relay.selectedMachineId && m.online,
  );
  return !selected;
};

export const App = () => {
  const locale = useIdeStore((s) => s.settings.locale);
  const needsRelayGate = useNeedsWebRelayGate();
  const [loadedMessages, setLoadedMessages] = useState<{
    locale: AppLocale;
    messages: Messages;
  } | null>(null);

  useEffect(() => {
    loadWebFonts();
  }, []);

  // Overlap persisted workspace hydration with locale message loading so the
  // IDE does not wait for messages before reading the home host catalog.
  useEffect(() => {
    if (needsRelayGate) {
      return;
    }
    void useIdeStore.getState().hydrate();
    useUiStore.getState().hydrateUi();
  }, [needsRelayGate]);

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
        {needsRelayGate ? <RelayLoginScreen /> : <IdeShell />}
      </ThemeProvider>
    </NextIntlClientProvider>
  );
};
