import type { FileUIPart, SourceDocumentUIPart } from "ai";
import { nanoid } from "nanoid";
import { useTranslations } from "next-intl";
import type {
  ChangeEventHandler,
  Dispatch,
  FormEvent,
  FormEventHandler,
  HTMLAttributes,
  SetStateAction,
} from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { InputGroup } from "@/components/ui/input-group";
import { cn } from "@/lib/utils";
import type { ProjectReference } from "@/types/ide";
import {
  LocalAttachmentsContext,
  LocalReferencedSourcesContext,
  useOptionalPromptInputController,
  type AttachmentsContext,
  type ReferencedSourcesContext,
} from "./prompt-input-context";
import {
  clearAttachments as releaseAttachments,
  removeAttachment,
  createAttachment,
  convertBlobUrlToDataUrl,
  selectPromptFiles,
  limitPromptFiles,
} from "./prompt-input-files";

export * from "./prompt-input-actions";
export * from "./prompt-input-context";
export * from "./prompt-input-controls";
export * from "./prompt-input-textarea";

export interface PromptInputMessage {
  text: string;
  files: FileUIPart[];
  references: ProjectReference[];
  /** Names of the `$skill` mentions the composer recognised in `text`. */
  skills?: string[];
}

export type PromptAttachmentFiles = AttachmentsContext["files"];
export type PromptAttachmentState = readonly [
  PromptAttachmentFiles,
  Dispatch<SetStateAction<PromptAttachmentFiles>>,
];

export type PromptInputProps = Omit<
  HTMLAttributes<HTMLFormElement>,
  "onSubmit" | "onError"
> & {
  // e.g., "image/*" or leave undefined for any
  accept?: string;
  multiple?: boolean;
  // When true, accepts drops anywhere on document. Default false (opt-in).
  globalDrop?: boolean;
  // Render a hidden input with given name and keep it in sync for native form posts. Default false.
  syncHiddenInput?: boolean;
  // Minimal constraints
  maxFiles?: number;
  // bytes
  maxFileSize?: number;
  clearOnSubmit?: "after-success" | "immediate";
  /** When supplied, the caller owns the files and their object URLs. */
  attachmentState?: PromptAttachmentState;
  onError?: (err: {
    code: "max_files" | "max_file_size" | "accept";
    message: string;
  }) => void;
  onSubmit: (
    message: PromptInputMessage,
    event: FormEvent<HTMLFormElement>,
  ) => void | Promise<void>;
};

export const PromptInput = ({
  className,
  accept,
  multiple,
  globalDrop,
  syncHiddenInput,
  maxFiles,
  maxFileSize,
  clearOnSubmit = "after-success",
  attachmentState,
  onError,
  onSubmit,
  children,
  ...props
}: PromptInputProps) => {
  const aiT = useTranslations("aiElements");
  const controller = useOptionalPromptInputController();
  const usingProvider = !!controller;

  const inputRef = useRef<HTMLInputElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  const localItems = useState<PromptAttachmentFiles>([]);
  const [items, setItems] = attachmentState ?? localItems;
  const files = usingProvider ? controller.attachments.files : items;

  const [referencedSources, setReferencedSources] = useState<
    (SourceDocumentUIPart & { id: string })[]
  >([]);

  const filesRef = useRef(files);

  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  const openFileDialogLocal = useCallback(() => {
    inputRef.current?.click();
  }, []);

  const providerAttachments = controller?.attachments;
  const add = useCallback(
    (fileList: File[] | FileList) => {
      const selected = selectPromptFiles([...fileList], accept, maxFileSize);
      if (typeof selected === "string") {
        onError?.({
          code: selected,
          message:
            selected === "accept"
              ? aiT("noAcceptedFiles")
              : aiT("filesExceedMaximumSize"),
        });
        return;
      }

      const batch = (count: number) => {
        const capped = limitPromptFiles(selected, count, maxFiles);
        if (capped.length < selected.length)
          onError?.({ code: "max_files", message: aiT("tooManyFiles") });
        return capped;
      };

      if (providerAttachments) {
        const capped = batch(providerAttachments.files.length);
        if (capped.length) providerAttachments.add(capped);
      } else {
        // Consecutive local drops can be queued before React renders.
        setItems((prev) => [
          ...prev,
          ...batch(prev.length).map(createAttachment),
        ]);
      }
    },
    [
      accept,
      aiT,
      maxFileSize,
      maxFiles,
      onError,
      providerAttachments,
      setItems,
    ],
  );

  const removeLocal = useCallback(
    (id: string) => setItems((prev) => removeAttachment(prev, id)),
    [setItems],
  );
  const clearAttachments = useCallback(() => {
    if (providerAttachments) providerAttachments.clear();
    else setItems(releaseAttachments);
  }, [providerAttachments, setItems]);

  const clearReferencedSources = useCallback(
    () => setReferencedSources([]),
    [],
  );

  const remove = usingProvider ? controller.attachments.remove : removeLocal;
  const openFileDialog = usingProvider
    ? controller.attachments.openFileDialog
    : openFileDialogLocal;

  const clear = useCallback(() => {
    clearAttachments();
    clearReferencedSources();
  }, [clearAttachments, clearReferencedSources]);

  const clearInputState = useCallback(() => {
    clear();
    if (usingProvider) {
      controller.textInput.clear();
    }
  }, [clear, controller, usingProvider]);

  useEffect(() => {
    if (!usingProvider) {
      return;
    }
    controller.__registerFileInput(inputRef, () => inputRef.current?.click());
  }, [usingProvider, controller]);

  useEffect(() => {
    if (syncHiddenInput && inputRef.current && files.length === 0) {
      inputRef.current.value = "";
    }
  }, [files, syncHiddenInput]);

  useEffect(() => {
    const target = globalDrop ? document : formRef.current;
    if (!target) return;
    type FileDropEvent = Event & Partial<Pick<DragEvent, "dataTransfer">>;
    const preventFileNavigation = (event: FileDropEvent) => {
      if (event.dataTransfer?.types?.includes("Files")) {
        event.preventDefault();
      }
    };
    const onDrop = (event: FileDropEvent) => {
      preventFileNavigation(event);
      if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
        add(event.dataTransfer.files);
      }
    };
    target.addEventListener("dragover", preventFileNavigation);
    target.addEventListener("drop", onDrop);
    return () => {
      target.removeEventListener("dragover", preventFileNavigation);
      target.removeEventListener("drop", onDrop);
    };
  }, [add, globalDrop]);

  const ownsFiles = !usingProvider && !attachmentState;
  useEffect(
    () => () => {
      if (ownsFiles) {
        releaseAttachments(filesRef.current);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cleanup only on unmount; filesRef always current
    [ownsFiles],
  );

  const handleChange: ChangeEventHandler<HTMLInputElement> = useCallback(
    (event) => {
      if (event.currentTarget.files) {
        add(event.currentTarget.files);
      }
      event.currentTarget.value = "";
    },
    [add],
  );

  const attachmentsCtx = useMemo<AttachmentsContext>(
    () => ({
      add,
      clear: clearAttachments,
      fileInputRef: inputRef,
      files: files.map((item) => ({ ...item, id: item.id })),
      openFileDialog,
      remove,
    }),
    [files, add, remove, clearAttachments, openFileDialog],
  );

  const refsCtx = useMemo<ReferencedSourcesContext>(
    () => ({
      add: (incoming: SourceDocumentUIPart[] | SourceDocumentUIPart) => {
        const array = Array.isArray(incoming) ? incoming : [incoming];
        setReferencedSources((prev) => [
          ...prev,
          ...array.map((source) => ({ ...source, id: nanoid() })),
        ]);
      },
      clear: clearReferencedSources,
      remove: (id: string) => {
        setReferencedSources((prev) =>
          prev.filter((source) => source.id !== id),
        );
      },
      sources: referencedSources,
    }),
    [referencedSources, clearReferencedSources],
  );

  const handleSubmit: FormEventHandler<HTMLFormElement> = useCallback(
    async (event) => {
      event.preventDefault();

      const form = event.currentTarget;
      const text = usingProvider
        ? controller.textInput.value
        : (() => {
            const formData = new FormData(form);
            return (formData.get("message") as string) || "";
          })();

      if (!usingProvider) {
        form.reset();
      }

      try {
        const convertedFiles: FileUIPart[] = await Promise.all(
          files.map(async ({ id: _id, ...item }) => {
            if (item.url?.startsWith("blob:")) {
              const dataUrl = await convertBlobUrlToDataUrl(item.url);
              return {
                ...item,
                url: dataUrl ?? item.url,
              };
            }
            return item;
          }),
        );

        const result = onSubmit(
          { files: convertedFiles, references: [], text },
          event,
        );

        if (clearOnSubmit === "immediate") {
          clearInputState();
        }

        if (result instanceof Promise) {
          try {
            await result;
            if (clearOnSubmit === "after-success") {
              clearInputState();
            }
          } catch {
            // Don't clear on error - user may want to retry
          }
        } else {
          if (clearOnSubmit === "after-success") {
            clearInputState();
          }
        }
      } catch {
        // Don't clear on error - user may want to retry
      }
    },
    [files, onSubmit, clearOnSubmit, clearInputState],
  );

  const inner = (
    <>
      <input
        accept={accept}
        aria-label={aiT("uploadFiles")}
        className="hidden"
        multiple={multiple}
        onChange={handleChange}
        ref={inputRef}
        type="file"
      />
      <form
        className={cn("w-full", className)}
        onSubmit={handleSubmit}
        ref={formRef}
        {...props}
      >
        <InputGroup className="overflow-hidden">{children}</InputGroup>
      </form>
    </>
  );

  return (
    <LocalAttachmentsContext.Provider value={attachmentsCtx}>
      <LocalReferencedSourcesContext.Provider value={refsCtx}>
        {inner}
      </LocalReferencedSourcesContext.Provider>
    </LocalAttachmentsContext.Provider>
  );
};
