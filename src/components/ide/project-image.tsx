import { ImageOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { fetchApiBlob, getProjectFileRawUrl } from "@/lib/api-client";
import { cn } from "@/lib/utils";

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
  projectPath,
}: {
  alt: string;
  className?: string;
  filePath: string;
  projectPath: string;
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
    return (
      <img
        alt={alt}
        className={cn("object-contain", className)}
        decoding="async"
        draggable={false}
        onError={() => setLoaded({ key, url: null })}
        src={url}
      />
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
