import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

/*
 * A segmented control: the items always sit together in one muted track, and a pressed item is
 * raised out of it, styled like an outline Button.
 *
 * In single-select mode the raised pill is one indicator element that slides to the pressed item,
 * like TabsList's. Base UI's ToggleGroup has no Indicator part, so it is measured here. With
 * `multiple`, several items can be pressed at once, so each pressed item paints its own pill.
 */

const toggleGroupClassName =
  "group/toggle-group relative isolate inline-flex w-fit shrink-0 items-center rounded-lg bg-surface-200/70 p-px text-muted-foreground data-vertical:flex-col data-vertical:items-stretch dark:bg-surface-800/60";

// The track adds 1px on each side, so items are 2px shorter than the matching Button size.
const toggleGroupItemVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-transparent font-medium whitespace-nowrap text-foreground/60 dark:text-muted-foreground transition-[color,background-color,box-shadow] outline-none hover:text-foreground dark:hover:text-foreground focus-visible:z-10 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-surface-400 dark:focus-visible:ring-surface-500 disabled:pointer-events-none disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50 aria-pressed:text-foreground dark:aria-pressed:text-foreground motion-reduce:transition-none group-data-vertical/toggle-group:justify-start [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      size: {
        sm: "h-[calc(--spacing(8)-2px)] min-w-[calc(--spacing(8)-2px)] px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        default:
          "h-[calc(--spacing(9)-2px)] min-w-[calc(--spacing(9)-2px)] px-2.5 text-sm",
        lg: "h-[calc(--spacing(10)-2px)] min-w-[calc(--spacing(10)-2px)] px-3 text-sm",
      },
    },
    defaultVariants: {
      size: "default",
    },
  },
);

// The pressed pill is styled like an outline Button. Used directly on items in multi-select
// groups, where there is no single indicator to slide.
//
// In dark mode zen uses border-input / bg-input/30, where --input is translucent white. Dream's
// dark --input is the same opaque surface as --muted, which would hide the pill in the track, so
// the same translucent whites are spelled out here.
const pressedItemClassName =
  "aria-pressed:border-border aria-pressed:bg-background aria-pressed:bg-clip-padding aria-pressed:shadow-xs dark:aria-pressed:border-white/15 dark:aria-pressed:bg-white/5";

const indicatorClassName =
  "pointer-events-none absolute top-0 left-0 rounded-md border border-border bg-background bg-clip-padding opacity-0 shadow-xs data-[active=true]:opacity-100 dark:border-white/15 dark:bg-white/5";

// Set inline and !important rather than as classes: next-themes' disableTransitionOnChange puts
// `* { transition: none !important }` on the page while the theme changes, which would otherwise
// stop the slide whenever pressing an item changes the theme (as the theme picker's items do).
const indicatorTransition =
  "translate 200ms ease-out, width 200ms ease-out, height 200ms ease-out";

type ToggleGroupSize = VariantProps<typeof toggleGroupItemVariants>["size"];

const ToggleGroupContext = React.createContext<{
  size?: ToggleGroupSize;
  hasIndicator?: boolean;
}>({
  size: "default",
  hasIndicator: false,
});

function ToggleGroupIndicator() {
  const ref = React.useRef<HTMLSpanElement>(null);

  React.useLayoutEffect(() => {
    const indicator = ref.current;
    const group = indicator?.parentElement;
    if (!indicator || !group) return;

    let frame = 0;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const setAnimate = (animate: boolean) => {
      if (animate && !reducedMotion.matches) {
        indicator.style.setProperty(
          "transition",
          indicatorTransition,
          "important",
        );
      } else {
        indicator.style.removeProperty("transition");
      }
    };

    const update = () => {
      const pressed = group.querySelector<HTMLElement>(
        ':scope > [data-slot="toggle-group-item"][aria-pressed="true"]',
      );

      if (!pressed) {
        indicator.dataset.active = "false";
        setAnimate(false);
        return;
      }

      // Appearing (first render, or nothing was pressed): jump into place, then slide from here on.
      const appearing = indicator.dataset.active !== "true";
      if (appearing) setAnimate(false);

      indicator.style.width = `${pressed.offsetWidth}px`;
      indicator.style.height = `${pressed.offsetHeight}px`;
      indicator.style.translate = `${pressed.offsetLeft}px ${pressed.offsetTop}px`;
      indicator.dataset.active = "true";

      if (appearing) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          setAnimate(true);
        });
      }
    };

    const resizeObserver = new ResizeObserver(update);
    const observeItems = () => {
      resizeObserver.disconnect();
      resizeObserver.observe(group);
      for (const item of group.querySelectorAll(
        ':scope > [data-slot="toggle-group-item"]',
      )) {
        resizeObserver.observe(item);
      }
    };

    const mutationObserver = new MutationObserver((records) => {
      if (records.some((record) => record.type === "childList")) observeItems();
      update();
    });
    mutationObserver.observe(group, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-pressed"],
    });

    // Start from scratch on every run. The DOM node outlives the effect, so after StrictMode's
    // mount-cleanup-mount it would still say active from the first run, which cancelled the
    // frame that turns the slide on; the second run would then never schedule it again.
    indicator.dataset.active = "false";
    setAnimate(false);

    observeItems();
    update();

    return () => {
      cancelAnimationFrame(frame);
      mutationObserver.disconnect();
      resizeObserver.disconnect();
    };
  }, []);

  return (
    <span
      ref={ref}
      aria-hidden
      data-slot="toggle-group-indicator"
      className={indicatorClassName}
    />
  );
}

function ToggleGroup({
  className,
  size = "default",
  orientation = "horizontal",
  multiple = false,
  children,
  ...props
}: ToggleGroupPrimitive.Props &
  VariantProps<typeof toggleGroupItemVariants> & {
    orientation?: "horizontal" | "vertical";
  }) {
  return (
    <ToggleGroupPrimitive
      data-slot="toggle-group"
      data-size={size}
      data-orientation={orientation}
      orientation={orientation}
      multiple={multiple}
      // Multi-select pills are separate, so a gap keeps neighbours from reading as one blob.
      className={cn(toggleGroupClassName, multiple && "gap-1", className)}
      {...props}
    >
      {multiple ? null : <ToggleGroupIndicator />}
      <ToggleGroupContext.Provider value={{ size, hasIndicator: !multiple }}>
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive>
  );
}

function ToggleGroupItem({
  className,
  size,
  ...props
}: TogglePrimitive.Props & VariantProps<typeof toggleGroupItemVariants>) {
  const context = React.useContext(ToggleGroupContext);
  const resolvedSize = size ?? context.size ?? "default";

  return (
    <TogglePrimitive
      data-slot="toggle-group-item"
      data-size={resolvedSize}
      className={cn(
        toggleGroupItemVariants({ size: resolvedSize }),
        !context.hasIndicator && pressedItemClassName,
        className,
      )}
      {...props}
    />
  );
}

export { ToggleGroup, ToggleGroupItem };
