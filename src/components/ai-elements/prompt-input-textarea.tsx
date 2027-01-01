import { useTranslations } from "next-intl";
import type {
  ChangeEvent,
  ClipboardEventHandler,
  ComponentProps,
  KeyboardEventHandler,
} from "react";
import { forwardRef, useCallback, useState } from "react";
import { InputGroupTextarea } from "@/components/ui/input-group";
import { cn } from "@/lib/utils";
import {
  useOptionalPromptInputController,
  usePromptInputAttachments,
} from "./prompt-input-context";

export type PromptInputTextareaProps = ComponentProps<
  typeof InputGroupTextarea
> & {
  /** False where Enter starts a new line, as Shift+Enter always does. */
  submitOnEnter?: boolean;
};

export const PromptInputTextarea = forwardRef<
  HTMLTextAreaElement,
  PromptInputTextareaProps
>(
  (
    {
      onChange,
      onKeyDown,
      className,
      placeholder,
      submitOnEnter = true,
      ...props
    },
    ref,
  ) => {
    const uiT = useTranslations("ui");
    const controller = useOptionalPromptInputController();
    const attachments = usePromptInputAttachments();
    const [isComposing, setIsComposing] = useState(false);

    const handleKeyDown: KeyboardEventHandler<HTMLTextAreaElement> =
      useCallback(
        (e) => {
          onKeyDown?.(e);

          if (e.defaultPrevented) {
            return;
          }

          if (e.key === "Enter" && submitOnEnter) {
            if (isComposing || e.nativeEvent.isComposing) {
              return;
            }
            if (e.shiftKey) {
              return;
            }
            e.preventDefault();

            const { form } = e.currentTarget;
            const submitButton = form?.querySelector(
              'button[type="submit"]',
            ) as HTMLButtonElement | null;
            if (!submitButton || submitButton.disabled) {
              return;
            }

            form?.requestSubmit();
          }

          if (
            e.key === "Backspace" &&
            e.currentTarget.value === "" &&
            attachments.files.length > 0
          ) {
            e.preventDefault();
            const lastAttachment = attachments.files.at(-1);
            if (lastAttachment) {
              attachments.remove(lastAttachment.id);
            }
          }
        },
        [onKeyDown, isComposing, attachments, submitOnEnter],
      );

    const handlePaste: ClipboardEventHandler<HTMLTextAreaElement> =
      useCallback(
        (event) => {
          const items = event.clipboardData?.items;

          if (!items) {
            return;
          }

          const files: File[] = [];

          for (const item of items) {
            if (item.kind === "file") {
              const file = item.getAsFile();
              if (file) {
                files.push(file);
              }
            }
          }

          if (files.length > 0) {
            event.preventDefault();
            attachments.add(files);
          }
        },
        [attachments],
      );

    const handleCompositionEnd = useCallback(() => setIsComposing(false), []);
    const handleCompositionStart = useCallback(() => setIsComposing(true), []);

    const controlledProps = controller
      ? {
          onChange: (e: ChangeEvent<HTMLTextAreaElement>) => {
            controller.textInput.setInput(e.currentTarget.value);
            onChange?.(e);
          },
          value: controller.textInput.value,
        }
      : {
          onChange,
        };

    return (
      <InputGroupTextarea
        className={cn("field-sizing-content max-h-48 min-h-16", className)}
        name="message"
        onCompositionEnd={handleCompositionEnd}
        onCompositionStart={handleCompositionStart}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        placeholder={placeholder ?? uiT("promptPlaceholder")}
        ref={ref}
        {...props}
        {...controlledProps}
      />
    );
  },
);

PromptInputTextarea.displayName = "PromptInputTextarea";
