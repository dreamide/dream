import { ImageUp, Pipette } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ColorSwatch } from "@/components/ui/color-swatch";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import { ICON_IMAGE_ACCEPT, readIconImage } from "../header/project-icon";
import { BOT_GLYPHS, type BotGlyph, BotIcon, botGlyphOf } from "./bot-icon";

type Icon = ProjectConfig["icon"];

// Mid tones that read on both the light and the dark sidebar.
export const COLORS = {
  red: "#ef4444",
  orange: "#f97316",
  amber: "#f59e0b",
  green: "#22c55e",
  teal: "#14b8a6",
  blue: "#3b82f6",
  violet: "#8b5cf6",
  pink: "#ec4899",
} as const;
const COLOR_NAMES = Object.keys(COLORS) as (keyof typeof COLORS)[];
const GLYPH_NAMES = Object.keys(BOT_GLYPHS) as BotGlyph[];

/** The default glyph in the default color is saved as no icon at all. */
export const glyphIcon = (glyph: BotGlyph, color: string | undefined): Icon =>
  glyph === "bot" && !color
    ? null
    : {
        source: "glyph",
        path: glyph,
        mimeType: "",
        mtimeMs: 0,
        ...(color ? { color } : {}),
      };

export function BotIconPicker({
  bot,
  onChange,
}: {
  bot: Pick<ProjectConfig, "icon" | "name" | "path">;
  onChange: (icon: Icon) => void;
}) {
  const t = useTranslations("bots");
  const projects = useTranslations("projects");
  const ui = useTranslations("ui");
  const fileInput = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState(false);
  const { icon } = bot;
  const uploaded = icon?.source === "custom";
  const glyph = botGlyphOf(icon);
  const color = uploaded ? undefined : icon?.color;
  const customColor =
    color && !COLOR_NAMES.some((name) => COLORS[name] === color)
      ? color
      : undefined;
  const change = (next: Icon) => {
    setFailed(false);
    onChange(next);
  };
  const upload = async (file: File) => {
    try {
      change(await readIconImage(file));
    } catch {
      setFailed(true);
    }
  };
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={projects("changeIcon")}
            title={projects("changeIcon")}
          />
        }
      >
        <BotIcon bot={bot} className="size-5" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={projects("changeIcon")}
        className="w-auto gap-3 p-3"
      >
        <div className="grid grid-cols-8 gap-1">
          {GLYPH_NAMES.map((name) => {
            const Glyph = BOT_GLYPHS[name];
            const selected = !uploaded && glyph === name;
            return (
              <Button
                key={name}
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t(`glyphs.${name}`)}
                aria-pressed={selected}
                title={t(`glyphs.${name}`)}
                className={cn(selected && "bg-muted dark:hover:bg-muted")}
                onClick={() => change(glyphIcon(name, color))}
              >
                <Glyph style={{ color }} />
              </Button>
            );
          })}
        </div>
        {/* An uploaded image keeps its own colors. */}
        {!uploaded && (
          <div className="flex items-center justify-between px-1">
            <ColorSwatch
              label={t("defaultColor")}
              selected={!color}
              background="var(--foreground)"
              onSelect={() => change(glyphIcon(glyph, undefined))}
            />
            {COLOR_NAMES.map((name) => (
              <ColorSwatch
                key={name}
                label={ui(`colors.${name}`)}
                selected={color === COLORS[name]}
                background={COLORS[name]}
                onSelect={() => change(glyphIcon(glyph, COLORS[name]))}
              />
            ))}
            <span
              className={cn(
                "relative flex size-6 items-center justify-center rounded-full border border-border shadow-xs focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-popover",
                customColor &&
                  "ring-2 ring-primary ring-offset-2 ring-offset-popover",
              )}
              style={{ background: customColor }}
            >
              {!customColor && (
                <Pipette className="size-3.5 text-muted-foreground" />
              )}
              <input
                type="color"
                aria-label={t("customColor")}
                title={t("customColor")}
                className="absolute inset-0 size-full cursor-pointer opacity-0"
                value={color ?? "#808080"}
                onChange={(event) =>
                  change(glyphIcon(glyph, event.target.value))
                }
              />
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => fileInput.current?.click()}
          >
            <ImageUp />
            {t("uploadImage")}
          </Button>
          {icon && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => change(null)}
            >
              {projects("resetIcon")}
            </Button>
          )}
          <input
            ref={fileInput}
            hidden
            type="file"
            accept={ICON_IMAGE_ACCEPT}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void upload(file);
            }}
          />
        </div>
        {failed && (
          <p role="alert" className="max-w-72 text-destructive text-sm">
            {projects("iconSaveFailed")}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
