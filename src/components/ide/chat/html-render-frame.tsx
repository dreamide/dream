import {
  decodeHtmlRender,
  MAX_HTML_HEIGHT,
  MIN_HTML_HEIGHT,
} from "@dream/protocol/html-render.js";
import type { DynamicToolUIPart } from "ai";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, apiClient } from "@/lib/api-client";
import { getDesktopApi } from "@/lib/electron";
import { useIdeStore } from "../ide-store";
import { htmlRenderDocument } from "./html-render-document";

type Reference = NonNullable<ReturnType<typeof decodeHtmlRender>>;

function Pending() {
  const t = useTranslations("common");
  return (
    <span className="text-muted-foreground text-sm" role="status">
      {t("loading")}…
    </span>
  );
}

function DocumentError({
  retry,
  unsupported,
}: {
  retry?: () => void;
  unsupported?: boolean;
}) {
  const t = useTranslations("chat");
  return (
    <div role="alert" className="flex gap-2 text-muted-foreground text-sm">
      {t(unsupported ? "visualUnsupported" : "visualUnavailable")}
      {retry && (
        <button className="underline" type="button" onClick={retry}>
          {t("retryHistoryLoad")}
        </button>
      )}
    </div>
  );
}

const DocumentFrame = memo(function DocumentFrame({
  chatId,
  attachmentId,
  title,
  height: initialHeight,
}: Reference & { chatId: string }) {
  const { forcedTheme, resolvedTheme } = useTheme();
  const theme = (forcedTheme ?? resolvedTheme) === "dark" ? "dark" : "light";
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(initialHeight);
  const [srcDoc, setSrcDoc] = useState<string>();
  const [error, setError] = useState<"missing" | "retry" | "unsupported">();

  useEffect(() => {
    if (error || srcDoc) return;
    const controller = new AbortController();
    const signal = controller.signal;
    // A new branch is visible before its seed transcript (and its copies of
    // the source documents) has necessarily reached the Host.
    const read = async () => {
      await useIdeStore.getState().ensureBranchSaved(chatId);
      signal.throwIfAborted();
      return apiClient.htmlDocument({ chatId, attachmentId }, { signal });
    };
    read().then(
      (result) => {
        if (signal.aborted) return;
        if (typeof result?.html === "string" && result.html)
          setSrcDoc(htmlRenderDocument(result.html));
        else setError("missing");
      },
      (cause) => {
        if (!signal.aborted)
          setError(
            cause instanceof ApiError && cause.status === 404
              ? "missing"
              : "retry",
          );
      },
    );
    return () => controller.abort();
  }, [chatId, attachmentId, error, srcDoc]);

  useLayoutEffect(() => {
    const element = frame.current;
    if (!element || !srcDoc || error) return;
    // An inherited script policy can prevent even the bootstrap from running.
    const timeout = window.setTimeout(() => setError("unsupported"), 5000);
    let lastHeight: number | undefined;
    function receive(event: MessageEvent) {
      if (
        event.origin !== "null" ||
        !event.source ||
        event.source !== element?.contentWindow
      )
        return;
      const data = event.data;
      if (
        data?.type !== "dream:height" ||
        !Number.isFinite(data.height) ||
        Object.keys(data).length !== 2
      )
        return;
      window.clearTimeout(timeout);
      const next = Math.min(
        MAX_HTML_HEIGHT,
        Math.max(MIN_HTML_HEIGHT, Math.ceil(data.height)),
      );
      if (next === lastHeight) return;
      lastHeight = next;
      setHeight(next);
    }
    window.addEventListener("message", receive);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("message", receive);
    };
  }, [srcDoc, error]);

  function sendTheme() {
    // Opaque origins require "*". Only the theme is sent.
    frame.current?.contentWindow?.postMessage(
      { type: "dream:theme", theme },
      "*",
    );
  }
  useEffect(sendTheme, [theme]);

  if (error)
    return (
      <DocumentError
        unsupported={error === "unsupported"}
        retry={error === "retry" ? () => setError(undefined) : undefined}
      />
    );
  if (!srcDoc) return <Pending />;
  return (
    <div className="w-full overflow-hidden rounded-lg border bg-background">
      <iframe
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; fullscreen 'none'; payment 'none'; usb 'none'; serial 'none'; hid 'none'"
        className="block w-full"
        onLoad={sendTheme}
        ref={frame}
        referrerPolicy="no-referrer"
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        style={{ height, colorScheme: theme }}
        title={title}
      />
    </div>
  );
});

export function HtmlRenderFrame({
  chatId,
  part,
  streaming,
}: {
  chatId: string;
  part: DynamicToolUIPart;
  streaming: boolean;
}) {
  if (
    streaming &&
    (part.state === "input-streaming" || part.state === "input-available")
  )
    return <Pending />;
  const reference = decodeHtmlRender(part);
  if (!reference) return <DocumentError />;
  if (!getDesktopApi()?.isolatedHtml) return <DocumentError unsupported />;
  return (
    <DocumentFrame
      key={`${chatId}:${reference.attachmentId}`}
      chatId={chatId}
      {...reference}
    />
  );
}
