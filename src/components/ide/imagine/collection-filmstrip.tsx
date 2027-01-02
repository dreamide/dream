import { useTranslations } from "next-intl";
import {
  type Dispatch,
  type SetStateAction,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import { ProjectImage } from "../project-image";
import type { ImageStack } from "./image-stacks";

// A 32px thumbnail with 4px on either side for the selection ring.
const STEP = 40;
const OVERSCAN = 2;

export type FilmstripPreview = { file: string; url: string | null };

export function CollectionFilmstrip({
  stacks,
  stack,
  projectPath,
  onSelect,
  onPreview,
}: {
  stacks: readonly ImageStack[];
  stack: ImageStack;
  projectPath: string;
  onSelect: (file: string) => void;
  onPreview: Dispatch<SetStateAction<FilmstripPreview | null>>;
}) {
  const t = useTranslations("imagine");
  const strip = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const selected = stacks.indexOf(stack);
  const [range, setRange] = useState({ start: 0, end: 0 });

  // Project images own their full-sized blobs. Only mount those near the strip.
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node) return;
    const measure = () => {
      const start = Math.max(0, Math.floor(node.scrollLeft / STEP) - OVERSCAN);
      const end =
        Math.ceil((node.scrollLeft + node.clientWidth) / STEP) + OVERSCAN;
      setRange((previous) =>
        previous.start === start && previous.end === end
          ? previous
          : { start, end },
      );
    };
    onPreview(null);
    node.scrollLeft = (selected + 0.5) * STEP - node.clientWidth / 2;
    measure();
    if (node.contains(document.activeElement)) {
      node
        .querySelector<HTMLButtonElement>('[aria-current="true"]')
        ?.focus({ preventScroll: true });
    }
    const observer = new ResizeObserver(() => {
      onPreview(null);
      measure();
    });
    observer.observe(node);
    node.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", measure);
    };
  }, [selected, onPreview]);

  const clearPreview = () => {
    onPreview(null);
  };

  // Keep the selected button focusable even when scrolled out of view.
  const visible = stacks.slice(range.start, range.end);
  if (selected < range.start || selected >= range.end) visible.push(stack);

  return (
    <nav
      aria-label={t("images")}
      className="min-w-0 px-1 [mask-image:linear-gradient(to_right,transparent,black_10px,black_calc(100%-10px),transparent)]"
      onPointerLeave={() => {
        pointer.current = null;
        clearPreview();
      }}
      onPointerCancel={clearPreview}
    >
      <div
        className="overflow-x-auto overscroll-x-contain [scrollbar-width:none]"
        ref={strip}
        onScroll={clearPreview}
        onWheel={(event) => {
          if (!event.ctrlKey && Math.abs(event.deltaY) > Math.abs(event.deltaX))
            event.currentTarget.scrollLeft +=
              event.deltaY * (event.deltaMode === 0 ? 1 : STEP);
        }}
      >
        <div
          className="relative"
          style={{ width: stacks.length * STEP, height: STEP }}
        >
          {visible.map((item, i) => {
            const current = item === stack;
            const position = current ? selected : range.start + i;
            return (
              <button
                key={item.latest}
                aria-current={current || undefined}
                aria-label={item.latest.split(/[\\/]/).pop()}
                tabIndex={current ? 0 : -1}
                type="button"
                style={{ width: STEP, height: STEP, left: position * STEP }}
                className="group/thumb absolute top-0 p-1 outline-none"
                onPointerMove={(event) => {
                  // A recentered strip can move under a stationary mouse.
                  if (event.pointerType !== "mouse") return;
                  const { clientX: x, clientY: y } = event;
                  if (pointer.current?.x === x && pointer.current.y === y)
                    return;
                  pointer.current = { x, y };
                  const button = event.currentTarget;
                  if (current) return clearPreview();
                  const img = button.querySelector("img");
                  const url = img?.naturalWidth ? img.src : null;
                  onPreview((previous) =>
                    previous?.file === item.latest
                      ? previous
                      : { file: item.latest, url },
                  );
                }}
                onClick={() => {
                  clearPreview();
                  if (!current) onSelect(item.latest);
                }}
              >
                <ProjectImage
                  alt=""
                  className={cn(
                    "size-full rounded-md object-cover transition group-focus-visible/thumb:ring-2 group-focus-visible/thumb:ring-primary",
                    current
                      ? "ring-2 ring-primary ring-offset-1 ring-offset-background"
                      : "opacity-65 group-hover/thumb:scale-110 group-hover/thumb:opacity-100",
                  )}
                  filePath={item.latest}
                  onLoad={(image) => {
                    const url = image.src;
                    onPreview((previous) =>
                      previous?.file === item.latest
                        ? { file: item.latest, url }
                        : previous,
                    );
                  }}
                  projectPath={projectPath}
                />
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
