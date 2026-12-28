import { useMemo } from "react";
import remarkBreaks from "remark-breaks";
import {
  defaultRehypePlugins,
  defaultRemarkPlugins,
  Streamdown,
  type StreamdownProps,
} from "streamdown";
import { StreamdownCodePre } from "@/components/ai-elements/streamdown-code-block";
import { useStreamdownPlugins } from "@/components/ai-elements/streamdown-plugins";

const lineBreakRemarkPlugins = [
  ...Object.values(defaultRemarkPlugins),
  remarkBreaks,
];

export type StreamdownMessageRendererProps = StreamdownProps & {
  /** Render single newlines as line breaks (for user-authored text). */
  lineBreaks?: boolean;
};

const StreamdownMessageRenderer = ({
  components,
  lineBreaks = false,
  rehypePlugins,
  ...props
}: StreamdownMessageRendererProps) => {
  const plugins = useStreamdownPlugins(props.children);
  // Run message-specific transforms after Streamdown's sanitization.
  const mergedRehypePlugins = useMemo(
    () =>
      rehypePlugins && [
        ...Object.values(defaultRehypePlugins),
        ...rehypePlugins,
      ],
    [rehypePlugins],
  );
  const mergedComponents = useMemo(
    () => ({ pre: StreamdownCodePre, ...components }),
    [components],
  );

  return (
    <Streamdown
      components={mergedComponents}
      plugins={plugins}
      rehypePlugins={mergedRehypePlugins}
      {...(lineBreaks ? { remarkPlugins: lineBreakRemarkPlugins } : {})}
      {...props}
    />
  );
};

export default StreamdownMessageRenderer;
