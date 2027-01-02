import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import dreamSvg from "@/assets/dream.svg";
import { Shimmer } from "@/components/ai-elements/shimmer";
import Sparkles from "@/components/ui/sparkles";
import { cn } from "@/lib/utils";

type AppLoadingScreenProps = {
  action?: ReactNode;
  className?: string;
  clockSync?: boolean;
  density?: number;
  height?: number;
  palette?: string[];
  position?: "top" | "bottom";
  shape?: "mixed" | "star" | "dot" | "glow" | "diamond" | "plus";
  sizeMul?: number;
  speed?: number;
  status?: string;
  syncKey?: string;
};

export const AppLoadingScreen = ({
  action,
  className,
  clockSync = true,
  density = 50,
  height = 256,
  palette = ["#ffffff", "#e0e4ff", "#b8beff", "#9098c9"],
  position = "bottom",
  shape = "mixed",
  sizeMul = 0.8,
  speed = 0.6,
  status,
  syncKey = "dream-loading-sparkles",
}: AppLoadingScreenProps) => {
  const t = useTranslations("app");

  return (
    <div
      aria-label={status ?? t("loadingDream")}
      className={cn(
        "fixed inset-0 z-50 flex flex-col items-center justify-center bg-background",
        className,
      )}
      role="status"
    >
      <div
        aria-hidden
        className="fixed inset-x-0 top-0 h-12 [-webkit-app-region:drag]"
      />
      <div className="relative">
        <Sparkles
          clockSync={clockSync}
          density={density}
          height={height}
          palette={palette}
          position={position}
          shape={shape}
          sizeMul={sizeMul}
          speed={speed}
          syncKey={syncKey}
        >
          <div className="relative z-10 flex h-64 w-16 items-center justify-center">
            <img alt="" className="size-16" draggable={false} src={dreamSvg} />
          </div>
        </Sparkles>
      </div>
      {(status || action) && (
        <div className="mt-2 flex flex-col items-center gap-3 px-6 text-center">
          {status && (
            <Shimmer className="max-w-md wrap-anywhere text-sm">
              {status}
            </Shimmer>
          )}
          {action}
        </div>
      )}
    </div>
  );
};
