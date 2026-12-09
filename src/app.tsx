import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { NextIntlClientProvider } from "next-intl";
import { useEffect, useState } from "react";
import { loadLocaleFonts, loadWebFonts } from "@/app/fonts";
import { IdeShell } from "@/components/ide/ide-shell";
import { RelayUnlockScreen } from "@/components/remote/relay-unlock-screen";
import { ThemeProvider } from "@/components/theme-provider";
import { type AppLocale, DEFAULT_LOCALE } from "@/i18n/config";
import { loadMessages, type Messages } from "@/i18n/messages";
import { hostFetch } from "@/lib/connections/host-endpoint";
import { getClientPlatform } from "@/lib/connections/platform";
import { useWebRelay, webRelay } from "@/lib/connections/relay-web";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { useUiStore } from "@/lib/ui-store";
import { useIdeStore } from "./components/ide/ide-store";

/**
 * In a browser, show the relay unlock / host-picker screen until unlocked
 * with an online host selected, or until bootstrap confirms this origin is
 * a direct paired host (`phase === "unavailable"`). Desktop never gates.
 */
const useNeedsWebRelayGate = () => {
  const platform = getClientPlatform();
  const relay = useWebRelay();
  useEffect(() => {
    if (platform.kind === "web") {
      void webRelay.bootstrap();
    }
  }, [platform.kind]);
  useEffect(() => {
    if (platform.kind === "web" && relay.phase === "unavailable") {
      void hostFetch(LOCAL_HOST_ID, HOST_ROUTES.remoteSession.path).catch(
        () => {},
      );
    }
  }, [platform.kind, relay.phase]);
  if (platform.kind !== "web") return false;
  if (relay.phase === "unavailable") return false;
  if (relay.phase !== "unlocked") return true;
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
        {needsRelayGate ? <RelayUnlockScreen /> : <IdeShell />}
      </ThemeProvider>
    </NextIntlClientProvider>
  );
};
