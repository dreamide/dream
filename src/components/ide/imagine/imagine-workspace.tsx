import { isImageFile } from "@dream/protocol/image-files.js";
import { Image, Settings } from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { isAnyModalOpen } from "@/lib/modal-visibility";
import type { ProjectConfig } from "@/types/ide";
import { useChatModelOptions } from "../chat/chat-panel-hooks";
import { ChatPanel } from "../chat-panel";
import { useHostAway } from "../connection/host-away-notice";
import { areProjectsEqualExceptLastUsedAt } from "../ide-state";
import { useIdeStore } from "../ide-store";
import { projectResourceKey, useProjectResource } from "../project-resources";
import { PROVIDER_PRESENTATION } from "../provider-presentation";
import { useShortcut } from "../shortcuts/shortcuts";
import { hostHasCapability } from "../store/host-capabilities";
import {
  CHAT_PANEL_MIN_WIDTH_PX,
  WORKSPACE_SIDE_NAV_WIDTH_PX,
} from "../workspace";
import { WorkspaceNavButton } from "../workspace/nav-button";
import { WorkspaceRightPanel } from "../workspace/right-panel";
import { RightRail } from "../workspace/right-rail";
import { useWorkspaceChat } from "../workspace/use-workspace-chat";
import { useWorkspaceWidth } from "../workspace/use-workspace-width";
import { ChatImages } from "./chat-image";
import { hostKeepsCollections } from "./collection-actions";
import { Gallery } from "./gallery";
import { imageProviders } from "./image-providers";
import { type ImageStack, stackImages } from "./image-stacks";
import { ImageView } from "./image-view";
import { useDeleteImages } from "./use-delete-images";

const COLLECTION_FILE_LIMIT = 5000;
const NO_STACKS: readonly ImageStack[] = [];

const holds = ({ versions }: ImageStack, file: string) =>
  versions.some((version) => version.file === file);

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

/** A collection: a chat, beside the images in the folder its chats share. Any
 * of them opens over both. */
const ImagineWorkspaceComponent = ({
  active,
  project,
}: {
  active: boolean;
  project: ProjectConfig;
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const width = useWorkspaceWidth(active, rootRef);
  const t = useTranslations("imagine");
  const [galleryOpen, setGalleryOpen] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const showChat = useCallback(() => setExpanded(false), []);
  const { focusComposer, mentionInChat, ui } = useWorkspaceChat(
    project,
    active,
    rootRef,
    showChat,
  );
  const { activeChatId } = ui;
  const chat = useIdeStore((s) =>
    s.chats.find((item) => item.id === activeChatId),
  );
  const setPanelSizes = useIdeStore((s) => s.setProjectPanelSizes);
  const [selected, setSelected] = useState<string | null>(null);
  const closeGallery = () => {
    if (panelRef.current?.contains(document.activeElement)) focusComposer();
    setExpanded(false);
    setGalleryOpen(false);
  };
  const toggleGallery = () => {
    if (galleryOpen) closeGallery();
    else setGalleryOpen(true);
  };
  useShortcut("toggleSidePanel", toggleGallery, active);
  useEffect(() => {
    if (!active || !expanded || selected !== null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !isAnyModalOpen()
      )
        showChat();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, expanded, selected, showChat]);

  const stacks = useCollectionImages(
    project,
    active && (galleryOpen || selected !== null),
  );
  const chatImages = useMemo(
    () => ({
      projectPath: project.path,
      show: setSelected,
    }),
    [project.path],
  );

  const position =
    stacks && selected
      ? stacks.findIndex((stack) => holds(stack, selected))
      : -1;
  // The folder may not list an image yet that the chat already shows.
  const shown: ImageStack | null =
    stacks?.[position] ??
    (selected
      ? {
          latest: selected,
          versions: [{ file: selected, madeFrom: null, prompt: null }],
        }
      : null);
  const beside = position < 0 ? NO_STACKS : (stacks ?? NO_STACKS);
  const next = beside[position + 1]?.latest ?? null;
  const previous = beside[position - 1]?.latest ?? null;

  const close = useCallback(() => setSelected(null), []);
  const use = useCallback(
    (file: string) => {
      setSelected(null);
      mentionInChat(file);
    },
    [mentionInChat],
  );
  const { deleteDialog, requestDelete } = useDeleteImages(project, (files) => {
    if (!selected || !files.includes(selected)) return;
    const left = shown?.versions.findLast(({ file }) => !files.includes(file));
    setSelected(left?.file ?? next ?? previous);
  });

  return (
    <div className="relative flex h-full overflow-hidden" ref={rootRef}>
      <div
        className="flex min-w-0 flex-1 flex-col"
        inert={expanded}
        style={{ minWidth: CHAT_PANEL_MIN_WIDTH_PX }}
      >
        <SetupNotice active={active} project={project} />
        {chat ? (
          <div className="min-h-0 flex-1">
            <ChatImages.Provider value={chatImages}>
              <ChatPanel
                chat={chat}
                isActive={active}
                key={chat.id}
                project={project}
              />
            </ChatImages.Provider>
          </div>
        ) : null}
      </div>
      <aside aria-label={t("images")} className="shrink-0" ref={panelRef}>
        <WorkspaceRightPanel
          onResizeEnd={(rightPanelWidth) =>
            setPanelSizes(project.id, (sizes) => ({
              ...sizes,
              rightPanelWidth,
            }))
          }
          open={galleryOpen}
          panelExpanded={expanded}
          rightRailWidth={WORKSPACE_SIDE_NAV_WIDTH_PX}
          width={ui.panelSizes.rightPanelWidth}
          workspaceWidth={width}
        >
          <Gallery
            expanded={expanded}
            onClose={closeGallery}
            onSelect={setSelected}
            onToggleExpanded={() => setExpanded((value) => !value)}
            projectPath={project.path}
            stacks={stacks}
          />
        </WorkspaceRightPanel>
      </aside>
      <RightRail>
        <WorkspaceNavButton
          active={galleryOpen}
          aria-expanded={galleryOpen}
          onClick={toggleGallery}
          title={t("images")}
        >
          <Image className="size-4" />
        </WorkspaceNavButton>
      </RightRail>
      {active && selected && shown ? (
        <ImageView
          chatId={chat?.id ?? null}
          dialog={deleteDialog}
          file={selected}
          next={next}
          onClose={close}
          onDelete={(file) => requestDelete([file])}
          onOpenChat={() => {
            close();
            focusComposer();
          }}
          onSelect={setSelected}
          onUse={use}
          previous={previous}
          projectId={project.id}
          projectPath={project.path}
          stack={shown}
        />
      ) : active ? (
        deleteDialog
      ) : null}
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
