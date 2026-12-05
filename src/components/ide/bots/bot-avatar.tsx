// A Bot's avatar: its uploaded image, or its emoji/initial on its color.
// Without a chosen color, one follows from its id, so every Bot keeps the same one.
import { useState } from "react";
import { cn } from "@/lib/utils";
import type { BotRecord } from "@/types/ide";

const COLORS = [
  "#2563eb",
  "#7c3aed",
  "#db2777",
  "#dc2626",
  "#ea580c",
  "#ca8a04",
  "#16a34a",
  "#0d9488",
  "#0891b2",
  "#4f46e5",
];

const colorOf = (id: string) => {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return COLORS[hash % COLORS.length];
};

const isAvatarImage = (value: string | undefined): value is string =>
  typeof value === "string" && value.startsWith("data:image/png;base64,");

export const BotAvatar = ({
  bot,
  className,
}: {
  bot: Pick<BotRecord, "avatar" | "id" | "name">;
  className?: string;
}) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const image = isAvatarImage(bot.avatar.image) ? bot.avatar.image : null;
  const showImage = image !== null && failedSrc !== image;
  const emoji = bot.avatar.emoji?.trim();
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-5 shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-medium text-[0.625rem] text-white leading-none",
        className,
      )}
      style={
        showImage
          ? undefined
          : { backgroundColor: bot.avatar.color ?? colorOf(bot.id) }
      }
    >
      {showImage ? (
        <img
          alt=""
          aria-hidden="true"
          className="size-full object-cover"
          draggable={false}
          onError={() => setFailedSrc(image)}
          src={image}
        />
      ) : (
        emoji || bot.name.trim().slice(0, 1).toLocaleUpperCase() || "?"
      )}
    </span>
  );
};
