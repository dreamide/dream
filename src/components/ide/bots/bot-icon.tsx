import {
  BookOpen,
  Bot,
  Brain,
  Bug,
  Calendar,
  ChartColumn,
  CodeXml,
  createLucideIcon,
  Database,
  Flame,
  Globe,
  Heart,
  type LucideIcon,
  Mail,
  MessageCircle,
  Music,
  Palette,
  Pencil,
  Rocket,
  Search,
  Shield,
  Sparkles,
  Star,
  Terminal,
  Wrench,
  Zap,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import { ProjectTabIcon } from "../header/project-tab-icon";

/** Lucide's bot with its usual plus in the corner; it has no such icon. */
export const BotPlus = createLucideIcon("bot-plus", [
  ["path", { d: "M12 8V4H8", key: "antenna" }],
  [
    "path",
    {
      d: "M14 8H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6",
      key: "head",
    },
  ],
  ["path", { d: "M2 14h2", key: "left-ear" }],
  ["path", { d: "M20 14h2", key: "right-ear" }],
  ["path", { d: "M9 13v2", key: "left-eye" }],
  ["path", { d: "M15 13v2", key: "right-eye" }],
  ["path", { d: "M19 2v6", key: "plus-vertical" }],
  ["path", { d: "M16 5h6", key: "plus-horizontal" }],
]);

/** The built-in icons, by the name a bot saves. */
export const BOT_GLYPHS = {
  bot: Bot,
  brain: Brain,
  sparkles: Sparkles,
  zap: Zap,
  rocket: Rocket,
  star: Star,
  heart: Heart,
  flame: Flame,
  code: CodeXml,
  terminal: Terminal,
  bug: Bug,
  wrench: Wrench,
  database: Database,
  globe: Globe,
  search: Search,
  shield: Shield,
  pencil: Pencil,
  book: BookOpen,
  message: MessageCircle,
  mail: Mail,
  calendar: Calendar,
  chart: ChartColumn,
  palette: Palette,
  music: Music,
} satisfies Record<string, LucideIcon>;

export type BotGlyph = keyof typeof BOT_GLYPHS;

/** The glyph a bot shows. One saved by a newer version reads as the default. */
export const botGlyphOf = (icon: ProjectConfig["icon"]): BotGlyph =>
  icon?.source === "glyph" && Object.hasOwn(BOT_GLYPHS, icon.path)
    ? (icon.path as BotGlyph)
    : "bot";

/** A bot's icon as its picture: an uploaded image fills it. */
export function BotAvatar({
  bot,
  className = "size-14",
}: {
  bot: Pick<ProjectConfig, "icon" | "name" | "path">;
  className?: string;
}) {
  return (
    <Avatar className={className}>
      {bot.icon?.source === "custom" ? (
        <AvatarImage alt="" src={bot.icon.path} />
      ) : null}
      <AvatarFallback>
        {bot.icon?.source === "custom" ? null : (
          <BotIcon bot={bot} className="size-1/2" />
        )}
      </AvatarFallback>
    </Avatar>
  );
}

export function BotIcon({
  bot,
  className = "size-4",
}: {
  bot: Pick<ProjectConfig, "icon" | "name" | "path">;
  className?: string;
}) {
  const { icon } = bot;
  if (icon?.source === "custom")
    return (
      <ProjectTabIcon
        className={className}
        icon={icon}
        projectName={bot.name}
        projectPath={bot.path}
        fallback={<Bot className={cn("shrink-0", className)} />}
      />
    );
  const Glyph = BOT_GLYPHS[botGlyphOf(icon)];
  return (
    <Glyph
      aria-hidden
      className={cn("shrink-0", className)}
      style={{ color: icon?.color }}
    />
  );
}
