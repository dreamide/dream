import type { ProjectIconInfo } from "@/types/ide";

export const areProjectIconsEqual = (
  left: ProjectIconInfo | null,
  right: ProjectIconInfo | null,
) =>
  left?.path === right?.path &&
  left?.mimeType === right?.mimeType &&
  left?.source === right?.source &&
  left?.mtimeMs === right?.mtimeMs;

export const normalizeProjectIconResponse = (
  value: unknown,
): ProjectIconInfo | null => {
  if (!value || typeof value !== "object") {
    return null;
  }

  const icon = value as Partial<ProjectIconInfo>;
  const iconPath = typeof icon.path === "string" ? icon.path.trim() : "";
  if (!iconPath) {
    return null;
  }

  return {
    mimeType:
      typeof icon.mimeType === "string" && icon.mimeType.trim()
        ? icon.mimeType.trim()
        : "application/octet-stream",
    mtimeMs: typeof icon.mtimeMs === "number" ? icon.mtimeMs : 0,
    path: iconPath,
    source:
      typeof icon.source === "string" && icon.source.trim()
        ? icon.source.trim()
        : "unknown",
  };
};

/** File types an uploaded icon can have. */
export const ICON_IMAGE_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon,image/vnd.microsoft.icon,image/avif,image/bmp,.ico";

/** An uploaded image as a custom icon, scaled to fit 128 pixels. */
export const readIconImage = async (file: File): Promise<ProjectIconInfo> => {
  if (file.size > 5 * 1024 * 1024) throw new Error("Image too large");
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const scale = Math.min(
      1,
      128 / Math.max(image.naturalWidth, image.naturalHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Unable to process image");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return {
      path: canvas.toDataURL("image/png"),
      mimeType: "image/png",
      source: "custom",
      mtimeMs: Date.now(),
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
};
