import {
  BookOpen,
  Bot,
  Brain,
  Bug,
  Calendar,
  ChartColumn,
  CodeXml,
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
}: {
  bot: Pick<ProjectConfig, "icon" | "name" | "path">;
}) {
  return (
    <Avatar className="size-14">
      {bot.icon?.source === "custom" ? (
        <AvatarImage alt="" src={bot.icon.path} />
      ) : null}
      <AvatarFallback>
        {bot.icon?.source === "custom" ? null : (
          <BotIcon bot={bot} className="size-7" />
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
