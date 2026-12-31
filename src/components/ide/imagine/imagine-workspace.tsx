import { isImageFile } from "@dream/protocol/image-files.js";
import { PanelRight, Settings } from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ProjectConfig } from "@/types/ide";
import { chatDrafts } from "../chat/chat-drafts";
import { useChatModelOptions } from "../chat/chat-panel-hooks";
import { mentionFile } from "../chat/composer-draft";
import { ChatPanel } from "../chat-panel";
import { useHostAway } from "../connection/host-away-notice";
import { areProjectsEqualExceptLastUsedAt } from "../ide-state";
import { useIdeStore } from "../ide-store";
import { projectResourceKey, useProjectResource } from "../project-resources";
import { PROVIDER_PRESENTATION } from "../provider-presentation";
import { useShortcut } from "../shortcuts/shortcuts";
import { hostHasCapability } from "../store/host-capabilities";
import {
  BROWSER_PANEL_MIN_WIDTH_PX,
  CHAT_PANEL_MIN_WIDTH_PX,
  PANEL_RESIZE_HANDLE_SIZE_PX,
  RESERVED_SLIDING_PANEL_TRANSITION,
} from "../workspace";
import { WorkspaceNavButton } from "../workspace/nav-button";
import { WorkspaceSlidingPanel } from "../workspace/sliding-panel";
import { useWorkspaceWidth } from "../workspace/use-workspace-width";
import { CollectionImages } from "./chat-image";
import { hostKeepsCollections } from "./collection-actions";
import { Gallery } from "./gallery";
import { imageProviders } from "./image-providers";
import { stackImages } from "./image-stacks";

const COLLECTION_FILE_LIMIT = 5000;

/** The collection's images with their versions, or null until they are known. */
const useCollectionImages = (
  { id, path }: Pick<ProjectConfig, "id" | "path">,
  active: boolean,
) => {
  const {
    data: history,
    error,
    loading,
  } = useProjectResource(
    // Without a history, every image is one of its own.
    hostHasCapability("image-edits")
      ? projectResourceKey("collectionHistory", path, {
          params: { projectId: id },
        })
      : null,
    { active },
  );
  const { data } = useProjectResource(
    projectResourceKey("projectFiles", path, {
      params: { maxResults: COLLECTION_FILE_LIMIT, order: "newest" },
    }),
    { active },
  );
  // A failed read keeps the last list, so images do not vanish.
  const last = useRef<string[] | null>(null);
  if (data) last.current = data.files;
  const files = last.current;
  // The first images appear in their stacks, not one by one.
  const pending = loading && !history && !error;
  return useMemo(
    () =>
      files && !pending
        ? stackImages(files.filter(isImageFile), history?.images ?? [])
        : null,
    [files, history, pending],
  );
};

/** Why no chat here can create an image, when none can. */
const SetupNotice = ({
  active,
  project,
}: {
  active: boolean;
  project: ProjectConfig;
}) => {
  const t = useTranslations("imagine");
  const listings = useIdeStore((s) => s.providerModels);
  const setSettingsOpen = useIdeStore((s) => s.setSettingsOpen);
  const setSettingsSection = useIdeStore((s) => s.setSettingsSection);
  const options = useChatModelOptions(active, project);
  const away = useHostAway(project);

  if (away) return null;
  const outdated = !hostKeepsCollections();
  // Until every provider has been looked for, none is known to be missing.
  const ready =
    !listings.fetchedAt || options.some((option) => option.installed);
  if (!outdated && ready) return null;
  return (
    <div
      className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-border border-b px-4 py-3 text-sm"
      role="status"
    >
      {outdated ? (
        t("hostOutdated")
      ) : (
        <>
          <p className="min-w-0 flex-1">
            <span className="font-medium">{t("setupTitle")}</span>{" "}
            <span className="text-muted-foreground">
              {t("setupDescription", {
                providers: imageProviders(listings)
                  .map((provider) => PROVIDER_PRESENTATION[provider].agentLabel)
                  .join(", "),
              })}
            </span>
          </p>
          <Button
            onClick={() => {
              setSettingsSection("providers");
              setSettingsOpen(true);
            }}
            size="sm"
            variant="outline"
          >
            <Settings />
            {t("openProviders")}
          </Button>
        </>
      )}
    </div>
  );
};

/** A collection: a chat, beside the images in the folder its chats share. */
const ImagineWorkspaceComponent = ({
  active,
  project,
}: {
  active: boolean;
  project: ProjectConfig;
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const width = useWorkspaceWidth(active, rootRef);
  const common = useTranslations("common");
  const t = useTranslations("imagine");
  const ui = useIdeStore(
    (s) => s.projects.find((item) => item.id === project.id)?.ui ?? project.ui,
  );
  const { activeChatId } = ui;
  const chat = useIdeStore((s) =>
    s.chats.find((item) => item.id === activeChatId),
  );
  const addChat = useIdeStore((s) => s.addChat);
  const setPanelSizes = useIdeStore((s) => s.setProjectPanelSizes);
  const [galleryOpen, setGalleryOpen] = useState(true);
  const stacks = useCollectionImages(project, active && galleryOpen);
  const [selected, setSelected] = useState<string | null>(null);
  const collectionImages = useMemo(
    () => ({
      projectPath: project.path,
      show(file: string) {
        setSelected(file);
        setGalleryOpen(true);
      },
    }),
    [project.path],
  );

  useEffect(() => {
    if (active && !activeChatId) addChat(project.id);
  }, [active, activeChatId, addChat, project.id]);

  const focusComposer = useCallback(() => {
    // After the draft has rendered, so the caret lands behind it.
    requestAnimationFrame(() => {
      const textarea = rootRef.current?.querySelector<HTMLTextAreaElement>(
        'textarea[name="message"]:not(:disabled)',
      );
      textarea?.focus();
      textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    });
  }, []);
  const handleUse = useCallback(
    (file: string) => {
      if (!activeChatId) return;
      chatDrafts.set(
        activeChatId,
        mentionFile(chatDrafts.get(activeChatId), file),
      );
      focusComposer();
    },
    [activeChatId, focusComposer],
  );

  useShortcut("newChat", () => addChat(project.id), active);
  useShortcut("focusChatInput", focusComposer, active);

  return (
    <div className="flex h-full overflow-hidden" ref={rootRef}>
      <div
        className="flex min-w-0 flex-1 flex-col"
        style={{ minWidth: CHAT_PANEL_MIN_WIDTH_PX }}
      >
        <SetupNotice active={active} project={project} />
        {chat ? (
          <div className="min-h-0 flex-1">
            <CollectionImages.Provider value={collectionImages}>
              <ChatPanel
                chat={chat}
                isActive={active}
                key={chat.id}
                project={project}
              />
            </CollectionImages.Provider>
          </div>
        ) : null}
      </div>
      <aside aria-label={t("images")} className="relative min-w-12 shrink-0">
        <WorkspaceNavButton
          aria-expanded={galleryOpen}
          aria-label={t("images")}
          className="absolute end-2 top-1.5 z-20 aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-muted aria-expanded:hover:text-foreground"
          onClick={() => setGalleryOpen((open) => !open)}
          title={common(galleryOpen ? "collapse" : "expand")}
          type="button"
        >
          <PanelRight className="size-4" />
        </WorkspaceNavButton>
        <WorkspaceSlidingPanel
          contentMinWidth={BROWSER_PANEL_MIN_WIDTH_PX}
          maxWidth={Math.max(
            BROWSER_PANEL_MIN_WIDTH_PX,
            width - CHAT_PANEL_MIN_WIDTH_PX - PANEL_RESIZE_HANDLE_SIZE_PX,
          )}
          minWidth={BROWSER_PANEL_MIN_WIDTH_PX}
          onResizeEnd={(rightPanelWidth) =>
            setPanelSizes(project.id, (sizes) => ({
              ...sizes,
              rightPanelWidth,
            }))
          }
          open={galleryOpen}
          panelClassName="border-border border-s"
          reserveSpace
          side="right"
          transition={RESERVED_SLIDING_PANEL_TRANSITION}
          width={ui.panelSizes.rightPanelWidth}
        >
          <Gallery
            active={active && galleryOpen}
            chatId={chat?.id ?? null}
            onSelect={setSelected}
            onUse={handleUse}
            project={project}
            selected={selected}
            stacks={stacks}
          />
        </WorkspaceSlidingPanel>
      </aside>
    </div>
  );
};

export const ImagineWorkspace = memo(
  ImagineWorkspaceComponent,
  (previous, next) =>
    previous.active === next.active &&
    areProjectsEqualExceptLastUsedAt(previous.project, next.project),
);
ImagineWorkspace.displayName = "ImagineWorkspace";
