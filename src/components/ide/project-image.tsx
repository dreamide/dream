import { ImageOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { fetchApiBlob, getProjectFileRawUrl } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { ImageLightboxContent } from "./chat/image-lightbox-content";

/** How far outside the view an image starts loading. */
const LOAD_MARGIN = "400px";

type Loaded = { key: string; url: string | null };

/**
 * An image file of a Project, read from its Host once it is near the view.
 * Its bytes are let go of when it is unmounted.
 */
export const ProjectImage = ({
  alt,
  className,
  filePath,
  onLoad,
  preview = false,
  projectPath,
  style,
}: {
  alt: string;
  className?: string;
  filePath: string;
  onLoad?: (image: HTMLImageElement) => void;
  /** Clicking it shows it full size, as an image in a message does. */
  preview?: boolean;
  projectPath: string;
  style?: CSSProperties;
}) => {
  const t = useTranslations("imagine");
  const placeholderRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const key = `${projectPath}\n${filePath}`;
  const url = loaded?.key === key ? loaded.url : undefined;

  useEffect(() => {
    const placeholder = placeholderRef.current;
    if (near || !placeholder) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: LOAD_MARGIN },
    );
    observer.observe(placeholder);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    const request = new AbortController();
    let objectUrl: string | null = null;
    void fetchApiBlob(getProjectFileRawUrl(projectPath, filePath), {
      signal: request.signal,
    }).then(
      (blob) => {
        if (request.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setLoaded({ key, url: objectUrl });
      },
      () => {
        if (!request.signal.aborted) setLoaded({ key, url: null });
      },
    );
    return () => {
      request.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [filePath, key, near, projectPath]);

  if (url) {
    const image = (
      <img
        alt={alt}
        className={cn("object-contain", preview ? "size-full" : className)}
        decoding="async"
        draggable={false}
        onLoad={(event) => onLoad?.(event.currentTarget)}
        onError={() => setLoaded({ key, url: null })}
        src={url}
        style={style}
      />
    );
    if (!preview) return image;
    return (
      <Dialog>
        <DialogTrigger
          render={
            <button
              className={cn(
                "block cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring",
                className,
              )}
              type="button"
            />
          }
        >
          {image}
        </DialogTrigger>
        <ImageLightboxContent label={alt} url={url} />
      </Dialog>
    );
  }
  return (
    <div
      className={cn(
        "flex items-center justify-center bg-muted text-muted-foreground",
        url === undefined && "animate-pulse motion-reduce:animate-none",
        className,
      )}
      ref={placeholderRef}
    >
      {url === null ? (
        <span
          aria-label={t("imageUnavailable")}
          role="img"
          title={t("imageUnavailable")}
        >
          <ImageOff className="size-5" />
        </span>
      ) : null}
    </div>
  );
};
