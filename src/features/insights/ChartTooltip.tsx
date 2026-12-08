import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

function chartMark(target: EventTarget | null) {
  return target instanceof Element ? target.closest("[data-chart-tip]") : null;
}

export function ChartTooltip({ children }: { children: ReactNode }) {
  const [mark, setMark] = useState<Element | null>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const text = mark?.getAttribute("data-chart-tip");

  useLayoutEffect(() => {
    const bubble = tooltip.current;
    if (!mark || !bubble) return;
    const chart = mark.closest("[data-chart]");
    const key = mark.getAttribute("data-chart-key");
    const active = Array.from(chart?.querySelectorAll("[data-chart-key]") ?? [])
      .filter((entry) => entry.getAttribute("data-chart-key") === key);
    active.forEach((entry) => entry.classList.add("chart-highlight"));

    function position() {
      if (!mark || !bubble) return;
      const anchor = mark.getBoundingClientRect();
      const legend = mark.closest(".donut__legend")?.getBoundingClientRect();
      const { width, height } = bubble.getBoundingClientRect();
      const inset = 8;
      if (!mark.isConnected || !anchor.width || !anchor.height || anchor.bottom <= 0 || anchor.top >= window.innerHeight
          || (legend && (anchor.bottom <= legend.top || anchor.top >= legend.bottom))
          || anchor.right <= 0 || anchor.left >= document.documentElement.clientWidth) {
        bubble.style.visibility = "hidden";
        return;
      }
      const limitX = document.documentElement.clientWidth - width - inset;
      const x = Math.max(inset, Math.min(anchor.left + (anchor.width - width) / 2, limitX));
      const above = anchor.top - height - inset;
      const below = anchor.bottom + inset;
      const y = Math.max(inset, Math.min(above >= inset ? above : below, window.innerHeight - height - inset));
      bubble.style.insetInlineStart = `${x}px`;
      bubble.style.insetBlockStart = `${y}px`;
      bubble.style.visibility = "visible";
    }

    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      active.forEach((entry) => entry.classList.remove("chart-highlight"));
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [mark, text]);

  return (
    <div className="insight-panels"
      onPointerOver={(event) => {
        const target = chartMark(event.target);
        if (event.pointerType !== "touch" && target) setMark(target);
      }}
      onPointerOut={(event) => {
        if (event.pointerType === "touch") return;
        const previous = chartMark(event.target);
        if (!previous) return;
        const related = event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
          ? chartMark(event.relatedTarget) : null;
        const focused = event.currentTarget.contains(document.activeElement) && chartMark(document.activeElement);
        setMark((current) => current === previous ? related || focused || null : current);
      }}
      onFocus={(event) => setMark(chartMark(event.target))}
      onBlur={(event) => setMark(event.currentTarget.contains(event.relatedTarget) ? chartMark(event.relatedTarget) : null)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && mark) {
          event.stopPropagation();
          setMark(null);
        }
      }}>
      {children}
      {text && createPortal(<div ref={tooltip} className="insight-tooltip" aria-hidden="true">{text}</div>, document.body)}
    </div>
  );
}
