// PROTOTYPE, throwaway: does Bots feel different from Chats when it opens on
// a bot's work instead of an empty composer?
// Three variants (?variant=A|B|C) on three screens (?screen=home|create|empty).
// Open /src/dev/bots-prototype/index.html on the development renderer.
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  Code2,
  Images,
  MessageSquare,
  Moon,
  Sun,
} from "lucide-react";
import { NextIntlClientProvider } from "next-intl";
import { ThemeProvider } from "next-themes";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { cn } from "@/lib/utils";
import "../../app/fonts";
import "./prototype.css";
import messages from "@/i18n/messages/en.json";
import { useBots } from "./data";
import { VariantA } from "./variant-a";
import { VariantB } from "./variant-b";
import { VariantC } from "./variant-c";

const VARIANTS = {
  A: { name: "Bot pages", View: VariantA },
  B: { name: "Inbox", View: VariantB },
  C: { name: "Timeline", View: VariantC },
};
type Variant = keyof typeof VARIANTS;
const KEYS = Object.keys(VARIANTS) as Variant[];
const SCREENS = { home: "Home", create: "New bot", empty: "First visit" };
type Screen = keyof typeof SCREENS;

const read = () => {
  const params = new URLSearchParams(location.search);
  const variant = params.get("variant") as Variant;
  const screen = params.get("screen") as Screen;
  return {
    screen: screen in SCREENS ? screen : ("home" as Screen),
    theme: params.get("theme") === "light" ? "light" : "dark",
    variant: variant in VARIANTS ? variant : ("A" as Variant),
  };
};

function Stage({ screen, variant }: { screen: Screen; variant: Variant }) {
  const bots = useBots(screen === "empty");
  const [creating, setCreating] = useState(screen === "create");
  const { View } = VARIANTS[variant];
  return <View bots={bots} creating={creating} setCreating={setCreating} />;
}

/** Stands in for the app's header, so the view sits where it would. */
const Header = () => (
  <header className="flex h-11 shrink-0 items-center border-b px-3">
    <div className="flex rounded-md bg-surface-200/70 p-0.5 dark:bg-surface-800/60">
      {[MessageSquare, Bot, Images, Code2].map((Icon) => (
        <span
          className={cn(
            "flex size-7 items-center justify-center rounded-sm text-muted-foreground",
            Icon === Bot && "bg-background text-foreground shadow-xs",
          )}
          key={Icon.displayName}
        >
          <Icon className="size-3.5" />
        </span>
      ))}
    </div>
  </header>
);

function App() {
  const [at, setAt] = useState(read);
  const go = (next: Partial<typeof at>) => {
    const to = { ...at, ...next };
    history.replaceState(null, "", `?${new URLSearchParams(to)}`);
    setAt(to);
  };
  const step = (by: number) =>
    go({
      variant:
        KEYS[(KEYS.indexOf(at.variant) + by + KEYS.length) % KEYS.length],
    });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        event.defaultPrevented ||
        target.closest(
          "input, textarea, [contenteditable], [role=dialog], [role=listbox]",
        )
      )
        return;
      if (event.key === "ArrowLeft") step(-1);
      if (event.key === "ArrowRight") step(1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const pill = "rounded-full px-2.5 py-1 hover:bg-white/15";
  return (
    <ThemeProvider
      attribute="class"
      disableTransitionOnChange
      enableSystem={false}
      forcedTheme={at.theme}
      storageKey="dream-bots-prototype-theme"
    >
      <div className="flex h-screen flex-col bg-background text-foreground">
        <Header />
        <div className="min-h-0 flex-1">
          <Stage
            key={`${at.variant}-${at.screen}`}
            screen={at.screen}
            variant={at.variant}
          />
        </div>
      </div>
      <div className="-translate-x-1/2 fixed bottom-3 left-1/2 z-[100] flex items-center gap-1 whitespace-nowrap rounded-full bg-fuchsia-700 p-1 text-white text-xs shadow-lg">
        <button
          aria-label="Previous variant"
          className={pill}
          onClick={() => step(-1)}
          type="button"
        >
          <ChevronLeft className="size-4" />
        </button>
        <span className="w-24 text-center font-medium">
          {at.variant} ({VARIANTS[at.variant].name})
        </span>
        <button
          aria-label="Next variant"
          className={pill}
          onClick={() => step(1)}
          type="button"
        >
          <ChevronRight className="size-4" />
        </button>
        <span className="mx-1 h-4 w-px bg-white/30" />
        {(Object.keys(SCREENS) as Screen[]).map((screen) => (
          <button
            aria-pressed={at.screen === screen}
            className={cn(pill, at.screen === screen && "bg-white/25")}
            key={screen}
            onClick={() => go({ screen })}
            type="button"
          >
            {SCREENS[screen]}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-white/30" />
        <button
          aria-label="Switch theme"
          className={pill}
          onClick={() => go({ theme: at.theme === "dark" ? "light" : "dark" })}
          type="button"
        >
          {at.theme === "dark" ? (
            <Sun className="size-4" />
          ) : (
            <Moon className="size-4" />
          )}
        </button>
      </div>
    </ThemeProvider>
  );
}

const root = document.getElementById("root");
if (import.meta.env.DEV && root)
  createRoot(root).render(
    <NextIntlClientProvider
      locale="en"
      messages={messages}
      timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone}
    >
      <App />
    </NextIntlClientProvider>,
  );
