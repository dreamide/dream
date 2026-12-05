import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import {
  defaultHighlightStyle,
  HighlightStyle,
  syntaxHighlighting,
} from "@codemirror/language";
import {
  closeSearchPanel,
  getSearchQuery,
  openSearchPanel,
  SearchQuery,
  search,
  searchPanelOpen,
  setSearchQuery,
} from "@codemirror/search";
import { tags } from "@lezer/highlight";
import CodeMirror, {
  EditorView,
  type Extension,
  type ReactCodeMirrorRef,
} from "@uiw/react-codemirror";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  type FileLineEnding,
  normalizeFileContentForEditor,
  serializeEditorContent,
} from "./file-buffers";
import { createFileCodeSearchPanel } from "./file-code-search-panel";
import type { ProjectFilePosition } from "./store/ide-store-types";

/** A position to select and scroll to; a new `requestId` reveals it again. */
export interface FileEditorReveal extends ProjectFilePosition {
  /** Also move keyboard focus into the editor. */
  focus: boolean;
  requestId: number;
}

interface FileCodeEditorProps {
  disabled?: boolean;
  filePath: string;
  lineEnding: FileLineEnding;
  lineNumbers?: boolean;
  onChange: (value: string) => void;
  onSearchOpenChange: (open: boolean) => void;
  reveal?: FileEditorReveal | null;
  searchRequest: number;
  value: string;
  wordWrap?: boolean;
}

const fileEditorTheme = EditorView.theme({
  "&": {
    backgroundColor: "var(--background) !important",
    color: "var(--foreground)",
    fontSize: "12px",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-content": {
    caretColor: "var(--foreground)",
    padding: "12px 0",
  },
  ".cm-activeLine": {
    backgroundColor:
      "color-mix(in oklab, var(--accent) 45%, transparent) !important",
  },
  ".cm-activeLineGutter": {
    backgroundColor:
      "color-mix(in oklab, var(--accent) 45%, transparent) !important",
  },
  ".cm-gutters": {
    backgroundColor: "var(--background) !important",
    borderRight: "0",
    color: "var(--muted-foreground)",
    minWidth: "48px",
    paddingLeft: "16px",
  },
  ".cm-line": {
    padding: "0 16px",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    minWidth: "32px",
    padding: "0",
  },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
    {
      backgroundColor: "var(--primary-selection) !important",
    },
  ".cm-content ::selection": {
    backgroundColor: "var(--primary-selection)",
  },
  ".cm-panels": {
    backgroundColor: "var(--background) !important",
    color: "var(--foreground)",
  },
  ".cm-panels-top": {
    borderBottom: "1px solid var(--border) !important",
    boxShadow: "0 1px 2px rgb(0 0 0 / 0.05)",
  },
  ".cm-panel.cm-search": {
    display: "block",
    padding: "0",
  },
  ".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label":
    {
      margin: "0",
    },
  ".cm-searchMatch": {
    backgroundColor: "color-mix(in oklab, var(--primary) 22%, transparent)",
    outline: "1px solid color-mix(in oklab, var(--primary) 45%, transparent)",
  },
  ".cm-searchMatch-selected": {
    backgroundColor: "color-mix(in oklab, var(--primary) 40%, transparent)",
    outline: "1px solid var(--primary)",
  },
  ".cm-scroller": {
    backgroundColor: "var(--background)",
    fontFamily:
      'var(--font-jetbrains-mono), ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
    lineHeight: "1.5",
    overflow: "auto",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--popover) !important",
    border: "1px solid var(--border) !important",
    color: "var(--popover-foreground)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent) !important",
    color: "var(--accent-foreground) !important",
  },
});

// CodeMirror's built-in light highlight style underlines Markdown headings.
// Keep headings bold without the underline in light mode (dark mode uses
// oneDark, which already omits the underline).
const fileEditorLightHighlighting = syntaxHighlighting(
  HighlightStyle.define(
    defaultHighlightStyle.specs.map((spec) =>
      spec.tag === tags.heading
        ? { fontWeight: "bold", tag: tags.heading }
        : spec,
    ),
    { themeType: "light" },
  ),
);

const getLanguageExtension = (filePath: string): Extension | null => {
  const extension = filePath.split(".").pop()?.toLowerCase() ?? "";

  switch (extension) {
    case "cjs":
    case "js":
    case "mjs":
      return javascript();
    case "jsx":
      return javascript({ jsx: true });
    case "cts":
    case "mts":
    case "ts":
      return javascript({ typescript: true });
    case "tsx":
      return javascript({ jsx: true, typescript: true });
    case "json":
      return json();
    case "css":
      return css();
    case "htm":
    case "html":
      return html();
    case "md":
    case "markdown":
      return markdown();
    case "py":
    case "pyw":
      return python();
    default:
      return null;
  }
};

const FILE_EDITOR_BASIC_SETUP = {
  autocompletion: false,
  bracketMatching: true,
  closeBrackets: true,
  foldGutter: false,
  highlightActiveLine: true,
  highlightActiveLineGutter: true,
  highlightSelectionMatches: true,
  lineNumbers: true,
} as const;

const FILE_EDITOR_BASIC_SETUP_NO_LINE_NUMBERS = {
  ...FILE_EDITOR_BASIC_SETUP,
  highlightActiveLineGutter: false,
  lineNumbers: false,
} as const;

const FileCodeEditor = ({
  disabled = false,
  filePath,
  lineEnding,
  lineNumbers = true,
  onChange,
  onSearchOpenChange,
  reveal = null,
  searchRequest,
  value,
  wordWrap = false,
}: FileCodeEditorProps) => {
  const { resolvedTheme } = useTheme();
  const t = useTranslations();
  const translateRef = useRef(t);
  const editorRef = useRef<ReactCodeMirrorRef>(null);
  const previousSearchRequestRef = useRef(searchRequest);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lineEndingRef = useRef(lineEnding);
  lineEndingRef.current = lineEnding;
  const editorValue = useMemo(
    () => normalizeFileContentForEditor(value, lineEnding),
    [lineEnding, value],
  );
  // Keep a stable identity across keystrokes so @uiw/react-codemirror does
  // not dispatch StateEffect.reconfigure of all extensions on every edit.
  const handleChange = useCallback((content: string) => {
    onChangeRef.current(serializeEditorContent(content, lineEndingRef.current));
  }, []);
  const extensions = useMemo(() => {
    const language = getLanguageExtension(filePath);
    return [
      fileEditorTheme,
      fileEditorLightHighlighting,
      search({
        createPanel: (view) =>
          createFileCodeSearchPanel(
            view,
            onSearchOpenChange,
            () => translateRef.current,
          ),
        top: true,
      }),
      EditorView.contentAttributes.of({
        "aria-label": t("editorSearch.editing", { path: filePath }),
      }),
      ...(wordWrap ? [EditorView.lineWrapping] : []),
      ...(language ? [language] : []),
    ];
  }, [filePath, onSearchOpenChange, wordWrap, t]);

  // The view is created after the first render, so a reveal is applied from
  // whichever comes second: the view's creation or the reveal's arrival.
  const revealRef = useRef(reveal);
  revealRef.current = reveal;
  const appliedRevealRef = useRef<number | null>(null);
  const applyReveal = useCallback((view: EditorView) => {
    const target = revealRef.current;
    if (!target || appliedRevealRef.current === target.requestId) {
      return;
    }
    appliedRevealRef.current = target.requestId;

    const { doc } = view.state;
    const line = doc.line(Math.min(Math.max(1, target.line), doc.lines));
    const from = Math.min(line.from + target.column, line.to);
    const to = Math.min(from + target.length, line.to);
    view.dispatch({
      effects: EditorView.scrollIntoView(from, { y: "center" }),
      selection: { anchor: from, head: to },
    });
    if (target.focus) {
      view.focus();
    }
  }, []);

  useEffect(() => {
    void reveal;
    const view = editorRef.current?.view;
    if (view) {
      applyReveal(view);
    }
  }, [applyReveal, reveal]);

  useEffect(() => {
    // The search panel has its own React root, so refresh its translated labels.
    translateRef.current = t;
    editorRef.current?.view?.dispatch({});
  }, [t]);

  useEffect(() => {
    if (previousSearchRequestRef.current === searchRequest) {
      return;
    }
    previousSearchRequestRef.current = searchRequest;

    const view = editorRef.current?.view;
    if (!view) {
      return;
    }

    if (searchPanelOpen(view.state)) {
      closeSearchPanel(view);
      view.focus();
    } else {
      openSearchPanel(view);
      const query = getSearchQuery(view.state);
      view.dispatch({
        effects: setSearchQuery.of(
          new SearchQuery({
            caseSensitive: query.caseSensitive,
            literal: query.literal,
            regexp: query.regexp,
            replace: "",
            search: "",
            wholeWord: query.wholeWord,
          }),
        ),
      });
    }
  }, [searchRequest]);

  return (
    <CodeMirror
      basicSetup={
        lineNumbers
          ? FILE_EDITOR_BASIC_SETUP
          : FILE_EDITOR_BASIC_SETUP_NO_LINE_NUMBERS
      }
      className="h-full overflow-hidden [&_.cm-editor]:h-full"
      editable={!disabled}
      extensions={extensions}
      height="100%"
      indentWithTab
      onChange={handleChange}
      onCreateEditor={applyReveal}
      readOnly={disabled}
      ref={editorRef}
      theme={resolvedTheme === "dark" ? "dark" : "light"}
      value={editorValue}
    />
  );
};

export default FileCodeEditor;
