import {
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

type Size = { width: number; height: number };
type Point = { x: number; y: number };
/** The point at the center of the viewport, in fractions of the image. */
type View = Point & { scale: number; stackId: string };

const STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
const MIN_SCALE = STEPS[0];
const MAX_SCALE = STEPS[STEPS.length - 1];

function constrain(center: number, viewport: number, length: number) {
  const edge = Math.min(0.5, viewport / (2 * length));
  return Math.max(edge, Math.min(1 - edge, center));
}

/** Both comparison layers use the same clipped frame and image offsets. */
export function useImageZoom(stackId: string, size: Size | undefined) {
  // The dialog portal can mount its viewport after the viewer's first render.
  const [element, setViewportElement] = useState<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [view, setView] = useState<View | null>(null);
  const drag = useRef<(Point & { start: Point; id: number }) | null>(null);
  const dragged = useRef(false);

  useLayoutEffect(() => {
    if (!element) return;
    const measure = () =>
      setViewport({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  if (view && view.stackId !== stackId) setView(null);
  const ready = !!size && viewport.width > 0 && viewport.height > 0;
  const fit = ready
    ? Math.min(1, viewport.width / size.width, viewport.height / size.height)
    : 1;
  // Fit follows the viewport, even when the whole image needs less than 50%.
  const scale = view?.scale ?? fit;
  const width = (size?.width ?? 1) * scale;
  const height = (size?.height ?? 1) * scale;
  const x = constrain(view?.x ?? 0.5, viewport.width, width);
  const y = constrain(view?.y ?? 0.5, viewport.height, height);
  const frame = {
    width: Math.min(width, viewport.width),
    height: Math.min(height, viewport.height),
  };
  const image = {
    width,
    height,
    left: frame.width / 2 - x * width,
    top: frame.height / 2 - y * height,
  };
  const zoomed = ready && scale > fit;
  const canPan = zoomed && (width > viewport.width || height > viewport.height);
  const fitWindow = () => setView(null);
  const change = (next: number, at?: Point) => {
    if (!ready) return;
    if (scale <= MIN_SCALE && next < scale) return;
    const target = Math.max(MIN_SCALE, Math.min(MAX_SCALE, next));
    // Keep the pixel under the pointer there as the image grows or shrinks.
    const delta = 1 / scale - 1 / target;
    setView({
      stackId,
      scale: target,
      x: constrain(
        x + ((at?.x ?? 0) * delta) / size.width,
        viewport.width,
        size.width * target,
      ),
      y: constrain(
        y + ((at?.y ?? 0) * delta) / size.height,
        viewport.height,
        size.height * target,
      ),
    });
  };

  const wheel = useEffectEvent((event: WheelEvent) => {
    if (!ready || !event.deltaY || drag.current) return;
    event.preventDefault();
    const rect = element?.getBoundingClientRect();
    if (!rect) return;
    const units = event.deltaMode === 0 ? event.deltaY : event.deltaY * 32;
    const factor = Math.exp(-Math.max(-120, Math.min(120, units)) / 450);
    change(scale * factor, {
      x: event.clientX - rect.left - rect.width / 2,
      y: event.clientY - rect.top - rect.height / 2,
    });
  });
  useEffect(() => {
    if (!element) return;
    const onWheel = (event: WheelEvent) => wheel(event);
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [element]);

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    dragged.current = false;
    if (!canPan) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      x,
      y,
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const from = drag.current;
    if (!from || from.id !== event.pointerId) return;
    const dx = event.clientX - from.start.x;
    const dy = event.clientY - from.start.y;
    if (!dragged.current && Math.hypot(dx, dy) < 4) return;
    dragged.current = true;
    setView({
      stackId,
      scale,
      x: constrain(from.x - dx / width, viewport.width, width),
      y: constrain(from.y - dy / height, viewport.height, height),
    });
  };
  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    if (!ready || (event.detail && dragged.current)) return;
    if (zoomed) return fitWindow();
    const box = event.currentTarget.getBoundingClientRect();
    setView({
      stackId,
      scale: scale < 1 ? 1 : 2,
      x: event.detail ? (event.clientX - box.left) / box.width : 0.5,
      y: event.detail ? (event.clientY - box.top) / box.height : 0.5,
    });
  };
  return {
    setViewportElement,
    frame,
    image,
    ready,
    zoomed,
    scale,
    fitting: view === null,
    fitWindow,
    canPan,
    canDecrease: ready && scale > MIN_SCALE,
    canIncrease: ready && scale < MAX_SCALE,
    increase: () => change(STEPS.find((step) => step > scale) ?? MAX_SCALE),
    decrease: () => change(STEPS.findLast((step) => step < scale) ?? MIN_SCALE),
    actualSize: () => change(1),
    toggle,
    pan: {
      onPointerDown,
      onPointerMove,
      onLostPointerCapture: () => {
        drag.current = null;
      },
    },
  };
}
