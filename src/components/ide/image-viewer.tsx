import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Eye,
  Info,
  Minus,
  MoveHorizontal,
  Plus,
  SquareSplitHorizontal,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Dialog, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { ProjectImage } from "./project-image";
import { useImageZoom } from "./use-image-zoom";

/** What the shown image is compared with, and what the two are called. */
type Comparison = { file: string; label: string; shownLabel: string };

const COMPARISON_LABEL_CLASS_NAME =
  "absolute top-2 rounded-md bg-background/80 px-1.5 py-0.5 text-foreground text-xs";

/** The divider moves across the visible part of the image, even when zoomed. */
const ComparisonSlider = ({
  comparison: { file, label, shownLabel },
  projectPath,
  image,
  zoomed,
  visible,
}: {
  comparison: Comparison;
  projectPath: string;
  image: ReturnType<typeof useImageZoom>["image"];
  zoomed: boolean;
  visible: boolean;
}) => {
  const t = useTranslations("imageViewer");
  const [split, setSplit] = useState(50);
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-0",
        !visible && "invisible",
      )}
    >
      <div
        className="absolute inset-0 overflow-hidden bg-surface-50 dark:bg-surface-900"
        style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
      >
        <ProjectImage
          alt={visible ? file : ""}
          className="size-full [&:is(img)]:absolute [&:is(img)]:max-w-none"
          style={image}
          filePath={file}
          projectPath={projectPath}
        />
        <span className={cn(COMPARISON_LABEL_CLASS_NAME, "left-2")}>
          {label}
        </span>
      </div>
      <div
        className="absolute inset-0"
        style={{ clipPath: `inset(0 0 0 ${split}%)` }}
      >
        <span className={cn(COMPARISON_LABEL_CLASS_NAME, "right-2")}>
          {shownLabel}
        </span>
      </div>
      {/* When zoomed, leave the image outside the handle available for panning. */}
      <input
        aria-label={t("compare")}
        className="peer pointer-events-auto absolute inset-0 m-0 size-full cursor-ew-resize appearance-none opacity-0 [&::-webkit-slider-thumb]:h-full [&::-webkit-slider-thumb]:w-px [&::-webkit-slider-thumb]:appearance-none"
        style={
          zoomed
            ? {
                clipPath: `inset(0 max(0px, calc(${100 - split}% - 18px)) 0 max(0px, calc(${split}% - 18px)))`,
              }
            : undefined
        }
        max={100}
        min={0}
        onChange={(event) => setSplit(event.target.valueAsNumber)}
        step={0.1}
        type="range"
        value={split}
      />
      <div
        className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_4px_rgba(0,0,0,0.5)] peer-focus-visible:*:ring-2 peer-focus-visible:*:ring-ring"
        style={{ left: `${split}%` }}
      >
        <span className="absolute top-1/2 left-1/2 flex size-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-black shadow-md">
          <MoveHorizontal className="size-4" />
        </span>
      </div>
    </div>
  );
};

/**
 * One image file of a Project over the whole window, below the title bar.
 * Mounted while it is open. A view adds what it can do with the image.
 */
export const ImageViewer = ({
  actions,
  aside,
  children,
  comparison = null,
  file,
  inputRef,
  newer = null,
  next,
  older = null,
  onClose,
  onShow,
  previous,
  projectPath,
  collection,
  stackId = file,
  version,
}: {
  /** Buttons in the header. */
  actions?: ReactNode;
  /** Version thumbnails to the left of the image. */
  aside?: ReactNode;
  /** Under the image. */
  children?: ReactNode;
  /** Offers to compare the image with this one. */
  comparison?: Comparison | null;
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
  collection?: {
    strip: ReactNode;
    preview: { file: string; url: string | null } | null;
    clearPreview: () => void;
    prompt: string | null;
  };
  /** Versions of one image share a zoom level and position. */
  stackId?: string;
  version?: string;
}) => {
  const t = useTranslations("imageViewer");
  const imagine = useTranslations("imagine");
  const common = useTranslations("common");
  const popupRef = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<
    Record<string, { height: number; width: number }>
  >({});
  const size = sizes[file];
  const zoom = useImageZoom(stackId, size);
  const zoomLabel = zoom.ready ? `${Math.round(zoom.scale * 100)}%` : "—";
  // For one image only: another starts out whole.
  const [comparedFile, setComparedFile] = useState<string | null>(null);
  const comparing = comparison !== null && comparedFile === file;
  // The neighbours load ahead and stay mounted, so stepping does not flash.
  const layers = [...new Set([file, older, newer, previous, next])].filter(
    (layer) => layer !== null,
  );

  // What had the focus can go away or be hidden by the last step.
  useEffect(() => {
    const popup = popupRef.current;
    const focused = document.activeElement;
    if (
      focused === document.body ||
      (popup?.contains(focused) &&
        !focused?.checkVisibility({ visibilityProperty: true }))
    )
      popup?.focus();
  });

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
    if (key !== "Escape" && collection?.preview) collection.clearPreview();
    // The divider's own keys.
    if (target.matches('input[type="range"]') && key.startsWith("Arrow"))
      return;
    // With nothing typed, the arrows are still for the images.
    if (
      target.matches("textarea") &&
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

  const zoomControls = (
    <ButtonGroup aria-label={t("zoom")}>
      <Button
        aria-label={t("zoomOut")}
        disabled={!zoom.canDecrease}
        onClick={zoom.decrease}
        size="icon-xs"
        title={t("zoomOut")}
        variant="outline"
      >
        <Minus />
      </Button>
      <Button
        aria-label={`${zoomLabel} · ${t("actualSize")}`}
        className="w-12 px-1 tabular-nums"
        disabled={!zoom.ready}
        onClick={zoom.actualSize}
        size="xs"
        title={`${t("actualSize")} (100%)`}
        variant="outline"
      >
        {zoomLabel}
      </Button>
      <Button
        aria-label={t("zoomIn")}
        disabled={!zoom.canIncrease}
        onClick={zoom.increase}
        size="icon-xs"
        title={t("zoomIn")}
        variant="outline"
      >
        <Plus />
      </Button>
    </ButtonGroup>
  );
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
          "absolute top-1/2 z-10 -translate-y-1/2 rounded-full bg-background transition-opacity focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 group-hover/canvas:opacity-100 dark:bg-background",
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
          if (!zoom.fitting) {
            zoom.fitWindow();
            return;
          }
          if (comparing) {
            setComparedFile(null);
            return;
          }
        }
        onClose();
      }}
      open
    >
      <DialogPortal>
        <DialogPrimitive.Popup
          className="fixed inset-x-0 top-12 bottom-0 z-50 flex flex-col bg-surface-50 text-foreground outline-none dark:bg-surface-900"
          data-slot="image-viewer"
          initialFocus={popupRef}
          onKeyDown={onKeyDown}
          ref={popupRef}
        >
          <header
            className={cn(
              "shrink-0 items-center gap-2 px-3",
              collection?.strip
                ? "grid grid-cols-[minmax(0,1fr)_auto] py-2 md:grid-cols-[minmax(0,1fr)_minmax(0,36%)_minmax(0,1fr)]"
                : "flex h-12",
            )}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2 md:col-start-1 md:row-start-1">
              <Button
                aria-label={common("back")}
                className="rounded-full bg-muted/60 hover:bg-muted"
                onClick={onClose}
                size="icon-sm"
                title={common("back")}
                variant="outline"
              >
                <ArrowLeft />
              </Button>
              <DialogTitle
                className="flex min-w-0 items-baseline gap-2 text-sm leading-normal"
                title={file}
              >
                <span className="truncate">{file.split(/[\\/]/).pop()}</span>
                {version ? (
                  <span className="shrink-0 text-muted-foreground text-xs max-sm:hidden">
                    · {version}
                  </span>
                ) : null}
              </DialogTitle>
              {collection && (
                <Popover>
                  <PopoverTrigger
                    render={
                      <Button
                        aria-label={imagine("imageInfo")}
                        title={imagine("imageInfo")}
                        variant="ghost"
                        size="icon-sm"
                      />
                    }
                  >
                    <Info />
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    className="max-h-[50vh] gap-2 overflow-auto break-words"
                  >
                    <PopoverTitle>{file}</PopoverTitle>
                    {size && (
                      <span className="text-muted-foreground text-xs">
                        {size.width} × {size.height}
                      </span>
                    )}
                    {collection.prompt && (
                      <p className="whitespace-pre-wrap">{collection.prompt}</p>
                    )}
                  </PopoverContent>
                </Popover>
              )}
            </div>
            {collection?.strip && (
              <div className="col-span-2 row-start-2 flex min-w-0 justify-center md:col-span-1 md:col-start-2 md:row-start-1">
                {collection.strip}
              </div>
            )}
            <div className="flex items-center justify-end gap-1 md:col-start-3">
              {comparison ? (
                <Button
                  aria-label={t("compare")}
                  aria-pressed={comparing}
                  className={cn(
                    "text-muted-foreground hover:text-foreground",
                    comparing && "bg-muted text-foreground",
                  )}
                  onClick={() => setComparedFile(comparing ? null : file)}
                  size="sm"
                  title={t("compare")}
                  variant="ghost"
                >
                  <SquareSplitHorizontal />
                  <span className="max-[1120px]:hidden">
                    {t("compareAction")}
                  </span>
                </Button>
              ) : null}
              {!collection && zoomControls}
              {actions}
            </div>
          </header>
          <div className="flex min-h-0 flex-1">
            {aside}
            <div className="flex min-w-0 flex-1 flex-col">
              <div
                className={cn(
                  "group/canvas relative mx-3 min-h-0 flex-1 overflow-hidden",
                  !children && "mb-3",
                )}
              >
                <div
                  ref={zoom.setViewportElement}
                  className={cn(
                    "absolute inset-2 flex items-center justify-center",
                    collection?.preview?.url && "pointer-events-none opacity-0",
                  )}
                >
                  <div
                    className={cn(
                      "relative size-full shrink-0 overflow-hidden rounded-lg",
                      zoom.ready && "shadow-md",
                    )}
                    style={zoom.ready ? zoom.frame : undefined}
                  >
                    {layers.map((layer) => {
                      const visible = layer === file;
                      return (
                        <button
                          aria-label={t("zoom")}
                          aria-pressed={visible && zoom.zoomed}
                          className={cn(
                            "absolute inset-0 touch-none overflow-hidden rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-foreground/50 focus-visible:ring-inset",
                            !visible && "invisible",
                            zoom.canPan
                              ? "cursor-grab active:cursor-grabbing"
                              : zoom.zoomed
                                ? "cursor-zoom-out"
                                : "cursor-zoom-in",
                          )}
                          key={layer}
                          onClick={zoom.toggle}
                          tabIndex={comparing ? -1 : undefined}
                          type="button"
                          {...zoom.pan}
                        >
                          <ProjectImage
                            alt={visible ? layer : ""}
                            className="size-full [&:is(img)]:absolute [&:is(img)]:max-w-none"
                            style={
                              visible && zoom.ready ? zoom.image : { width: 0 }
                            }
                            filePath={layer}
                            onLoad={(img) => {
                              const { naturalHeight, naturalWidth } = img;
                              setSizes((known) => ({
                                ...known,
                                [layer]: {
                                  height: naturalHeight,
                                  width: naturalWidth,
                                },
                              }));
                            }}
                            projectPath={projectPath}
                          />
                        </button>
                      );
                    })}
                    {comparison && zoom.ready ? (
                      <ComparisonSlider
                        comparison={comparison}
                        key={`${file}\n${comparison.file}`}
                        projectPath={projectPath}
                        image={zoom.image}
                        zoomed={zoom.zoomed}
                        visible={comparing}
                      />
                    ) : null}
                  </div>
                </div>
                {collection?.preview?.url && (
                  <div className="pointer-events-none absolute inset-2 flex items-center justify-center">
                    <img
                      alt=""
                      src={collection.preview.url}
                      onError={collection.clearPreview}
                      className="max-h-full max-w-full rounded-lg object-contain shadow-xl"
                    />
                    <span className="absolute top-2 flex max-w-[80%] items-center gap-1.5 rounded-full bg-background/90 px-3 py-1 text-xs shadow-sm">
                      <Eye className="size-3.5 shrink-0" />
                      <span className="truncate">
                        {collection.preview.file.split(/[\\/]/).pop()}
                      </span>
                    </span>
                  </div>
                )}
                {collection && (
                  <div
                    className={cn(
                      "absolute right-3 bottom-3 z-10 rounded-md bg-background shadow-sm transition-opacity focus-within:opacity-100 group-hover/canvas:opacity-100",
                      zoom.fitting && "[@media(hover:hover)]:opacity-0",
                      collection.preview?.url &&
                        "pointer-events-none opacity-0!",
                    )}
                  >
                    {zoomControls}
                  </div>
                )}
                {step(previous, t("previous"), "left-3", <ChevronLeft />)}
                {step(next, t("next"), "right-3", <ChevronRight />)}
              </div>
              {children}
            </div>
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
};
