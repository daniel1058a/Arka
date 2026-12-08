import { useId, useRef, useState, type CSSProperties } from "react";
import { useLocale } from "../../locales/locale";

function excerpt(text: string) {
  const lines = text.split("\n");
  const firstLines = lines.slice(0, 3).join("\n").trimEnd();
  const boundary = Array.from(firstLines.matchAll(/\s+/gu), (space) => space.index);
  const end = boundary.filter((index) => index > 0 && index <= 260).at(-1) ?? boundary.find((index) => index > 0);
  return firstLines.length > 260 && end !== undefined ? firstLines.slice(0, end) : firstLines;
}

export function CollapsibleDescription({ text, preview = false }: { text: string; preview?: boolean }) {
  const { t: { seriesDetail: copy } } = useLocale();
  const [{ expanded, start }, setDisclosure] = useState<{ expanded: boolean; start?: number }>({ expanded: false });
  const paragraph = useRef<HTMLParagraphElement>(null);
  const id = useId();
  const summary = excerpt(text);
  const abbreviated = summary !== text.trimEnd() && summary.length > 0;
  const complete = expanded || !abbreviated;

  return (
    <div className="description-disclosure">
      <p ref={paragraph} id={id} data-disclosure={start === undefined ? undefined : expanded ? "expand" : "collapse"}
        style={start === undefined ? undefined : { "--description-start": `${start}px` } as CSSProperties}>
        {complete ? text : summary + "…"}
      </p>
      {abbreviated && (preview
        ? <span className="description-disclosure__toggle text-button">{copy.showDescription}</span>
        : <button className="description-disclosure__toggle text-button" type="button" aria-expanded={expanded}
          aria-controls={id} onClick={() => setDisclosure({ expanded: !expanded,
            start: window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches
              ? paragraph.current?.getBoundingClientRect().height : undefined })}>
          {expanded ? copy.hideDescription : copy.showDescription}
        </button>)}
    </div>
  );
}
