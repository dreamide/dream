import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { ProjectImage } from "./project-image";

/** Where the image was clicked, as a share of its width and height. */
type Zoom = { file: string; x: number; y: number };

/**
 * One image file of a Project over the whole window, below the title bar.
 * Mounted while it is open. A view adds what it can do with the image.
 */
export const ImageViewer = ({
  actions,
  aside,
  children,
  comparing = null,
  file,
  inputRef,
  newer = null,
  next,
  older = null,
  onClose,
  onShow,
  previous,
  projectPath,
}: {
  /** Buttons in the header. */
  actions?: ReactNode;
  /** Beside the image. */
  aside?: ReactNode;
  /** Under the image. */
  children?: ReactNode;
  /** A file shown in place of `file` for now. */
  comparing?: string | null;
  file: string;
  /** The field that takes what is typed anywhere in the viewer. */
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  /** The versions beside this one, if any. */
  newer?: string | null;
  next: string | null;
  older?: string | null;
  onClose: () => void;
  onShow: (file: string) => void;
  previous: string | null;
  projectPath: string;
}) => {
  const t = useTranslations("imageViewer");
  const common = useTranslations("common");
  const popupRef = useRef<HTMLDivElement>(null);
  const shownRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<Zoom | null>(null);
  const zoomed = zoom?.file === file ? zoom : null;
  const shown = comparing ?? file;
  // The neighbours load ahead and stay mounted, so stepping does not flash.
  const layers = [
    ...new Set([file, comparing, older, newer, previous, next]),
  ].filter((layer) => layer !== null);

  useLayoutEffect(() => {
    const view = shownRef.current;
    if (!zoomed || !view) return;
    view.scrollLeft = zoomed.x * view.scrollWidth - view.clientWidth / 2;
    view.scrollTop = zoomed.y * view.scrollHeight - view.clientHeight / 2;
  }, [zoomed]);

  // A button that went away with the last step takes the focus with it.
  useEffect(() => {
    if (document.activeElement === document.body) popupRef.current?.focus();
  });

  const toggleZoom = (event: MouseEvent<HTMLButtonElement>) => {
    if (zoomed) {
      setZoom(null);
      return;
    }
    const image = event.currentTarget.querySelector("img");
    // At its full size already.
    if (!image || image.naturalWidth <= image.clientWidth) return;
    // A key press has no position; a click beside the image is not on it.
    if (event.detail === 0) {
      setZoom({ file, x: 0.5, y: 0.5 });
      return;
    }
    if (event.target !== image) return;
    const box = image.getBoundingClientRect();
    setZoom({
      file,
      x: (event.clientX - box.left) / box.width,
      y: (event.clientY - box.top) / box.height,
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { key, target } = event;
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.nativeEvent.isComposing ||
      !(target instanceof HTMLElement) ||
      // A menu or dialog opened from here.
      !event.currentTarget.contains(target)
    )
      return;
    // With nothing typed, the arrows are still for the images.
    if (
      target.matches("input, textarea") &&
      (target !== inputRef?.current || inputRef.current.value)
    )
      return;
    const to = {
      ArrowDown: older,
      ArrowLeft: previous,
      ArrowRight: next,
      ArrowUp: newer,
    }[key];
    if (to !== undefined) {
      if (event.shiftKey) return;
      event.preventDefault();
      if (to) onShow(to);
    } else if (key.length === 1 && key !== " ") {
      // The field gets this key too.
      inputRef?.current?.focus();
    }
  };

  const step = (
    to: string | null,
    label: string,
    side: string,
    icon: ReactNode,
  ) =>
    to ? (
      <Button
        aria-label={label}
        className={cn(
          "absolute top-1/2 z-10 -translate-y-1/2 rounded-full bg-background dark:bg-background",
          side,
        )}
        onClick={() => onShow(to)}
        size="icon"
        title={label}
        variant="outline"
      >
        {icon}
      </Button>
    ) : null;

  return (
    <Dialog
      disablePointerDismissal
      // The title bar above stays in use.
      modal="trap-focus"
      onOpenChange={(open, details) => {
        if (open) return;
        if (details.reason === "escape-key") {
          const input = inputRef?.current;
          // Escape leaves a typed change, then the zoom, then the viewer.
          if (input?.value && document.activeElement === input) {
            popupRef.current?.focus();
            return;
          }
          if (zoomed) {
            setZoom(null);
            return;
          }
        }
        onClose();
      }}
      open
    >
      <DialogPortal>
        <DialogPrimitive.Popup
          className="fixed inset-x-0 top-12 bottom-0 z-50 flex flex-col border-border border-t bg-background text-foreground outline-none"
          data-slot="image-viewer"
          initialFocus={popupRef}
          onKeyDown={onKeyDown}
          ref={popupRef}
        >
          <header className="flex h-11 shrink-0 items-center gap-1 px-2">
            <Button
              aria-label={common("close")}
              className="text-muted-foreground hover:text-foreground"
              onClick={onClose}
              size="icon-sm"
              title={common("close")}
              variant="ghost"
            >
              <X />
            </Button>
            <DialogTitle
              className="min-w-0 flex-1 truncate text-sm leading-normal"
              title={file}
            >
              {file}
            </DialogTitle>
            {actions}
          </header>
          <div className="flex min-h-0 flex-1">
            <div className="relative min-w-0 flex-1">
              {layers.map((layer) => {
                const visible = layer === shown;
                const full = visible && zoomed !== null;
                return (
                  <div
                    className={cn(
                      "absolute inset-0",
                      full ? "overflow-auto" : "px-16 py-2",
                      !visible && "invisible",
                    )}
                    key={layer}
                    ref={visible ? shownRef : undefined}
                  >
                    <button
                      aria-label={t("zoom")}
                      aria-pressed={full}
                      className={cn(
                        "flex cursor-default items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                        full ? "min-h-full w-max min-w-full" : "size-full",
                      )}
                      onClick={toggleZoom}
                      type="button"
                    >
                      <ProjectImage
                        alt={visible ? layer : ""}
                        className={
                          full
                            ? "max-w-none cursor-zoom-out"
                            : "size-full cursor-zoom-in rounded-lg [&:is(img)]:size-auto [&:is(img)]:max-h-full [&:is(img)]:max-w-full"
                        }
                        filePath={layer}
                        projectPath={projectPath}
                      />
                    </button>
                  </div>
                );
              })}
              {step(previous, t("previous"), "left-3", <ChevronLeft />)}
              {step(next, t("next"), "right-3", <ChevronRight />)}
            </div>
            {aside}
          </div>
          {children}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
};
