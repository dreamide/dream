import { useTranslations } from "next-intl";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { getDesktopApi } from "@/lib/electron";
import type { BrowserElementSelection } from "./browser-element-feedback";
import { getElementCaptureRect } from "./browser-feedback";
import {
  BROWSER_INSPECTOR_CANCEL_SCRIPT,
  BROWSER_INSPECTOR_SCRIPT,
  type InspectedElement,
} from "./browser-inspector-script";
import { useIdeStore } from "./ide-store";

export const getWebviewZoomFactor = (webview: ElectronWebviewElement) => {
  try {
    return webview.getZoomFactor();
  } catch {
    return 1;
  }
};

async function captureElement(
  webview: ElectronWebviewElement,
  element: InspectedElement,
) {
  try {
    const rect = getElementCaptureRect(element, getWebviewZoomFactor(webview));
    if (!rect) return null;
    const capture = await getDesktopApi()?.captureBrowserPage({
      rect,
      webContentsId: webview.getWebContentsId(),
    });
    return capture?.dataUrl ?? null;
  } catch {
    // Feedback can still describe the element without a screenshot.
    return null;
  }
}

async function cancelPicker(webview: ElectronWebviewElement) {
  try {
    await webview.executeJavaScript(BROWSER_INSPECTOR_CANCEL_SCRIPT);
  } catch {
    /* A detached guest has no picker left to cancel. */
  }
}

type Inspection = {
  tabId: string;
  webview: ElectronWebviewElement;
  picking: boolean;
};

export function useBrowserInspector(
  projectId: string,
  tabId: string | null,
  getActiveWebview: () => ElectronWebviewElement | null,
) {
  const browserT = useTranslations("browser");
  const updateStatus = useIdeStore((s) => s.updateBrowserTabStatus);
  const [elementSelection, setElementSelection] =
    useState<BrowserElementSelection | null>(null);
  const [isInspecting, setInspecting] = useState(false);
  // A tab can start another selection while the previous capture is pending.
  const pending = useRef<Inspection | null>(null);
  const stop = useCallback(() => {
    const request = pending.current;
    if (!request) return;
    pending.current = null;
    setInspecting(false);
    if (request.picking) void cancelPicker(request.webview);
  }, []);

  useLayoutEffect(() => {
    if (!tabId) return;
    return () => {
      if (pending.current?.tabId === tabId) stop();
    };
  }, [tabId, stop]);

  const onNavigation = useCallback(
    (id: string) => {
      if (pending.current?.tabId === id) stop();
      setElementSelection((selection) =>
        selection?.tabId === id ? null : selection,
      );
    },
    [stop],
  );

  const start = async () => {
    const webview = getActiveWebview();
    if (!tabId || !webview) return;
    const request = { tabId, webview, picking: true };
    pending.current = request;
    updateStatus(projectId, tabId, { error: null });
    setElementSelection(null);
    setInspecting(true);
    try {
      const element = (await webview.executeJavaScript(
        BROWSER_INSPECTOR_SCRIPT,
        true,
      )) as InspectedElement | null;
      if (pending.current !== request || !element) return;
      request.picking = false;
      setInspecting(false);
      const imageDataUrl = await captureElement(webview, element);
      if (pending.current === request)
        setElementSelection({ tabId, element, imageDataUrl });
    } catch {
      if (pending.current === request)
        updateStatus(projectId, tabId, { error: browserT("inspectFailed") });
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setInspecting(false);
      }
    }
  };

  useEffect(() => {
    if (!isInspecting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        stop();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isInspecting, stop]);

  return {
    isInspecting,
    elementSelection,
    onNavigation,
    closeElementFeedback: useCallback(() => setElementSelection(null), []),
    handleToggleInspecting: () => {
      if (pending.current?.picking) stop();
      else void start();
    },
  };
}
