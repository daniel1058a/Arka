import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "../../locales/locale";

// Viewport dimensions in CSS pixels, before subtracting the sidebar.
const presets = {
  compact: { width: 760, height: 650, sidebar: "rail" },
  standard: { width: 1366, height: 768, sidebar: "expanded" },
  wide: { width: 2560, height: 1440, sidebar: "expanded" },
} as const;
type PreviewMode = "current" | keyof typeof presets;
const modes: PreviewMode[] = ["current", "compact", "standard", "wide"];

export function BannerPreview({ children }: { children: ReactNode }) {
  const { t: { homeBanner: copy } } = useLocale();
  return <WorkspacePreview label={copy.preview}>{children}</WorkspacePreview>;
}

export function WorkspacePreview({ children, label, panoramic = false }: {
  children: ReactNode;
  label: string;
  panoramic?: boolean;
}) {
  const { t: { homeBanner: copy, entryDesign } } = useLocale();
  const [mode, setMode] = useState<PreviewMode>("current");
  const host = useRef<HTMLDivElement>(null);
  const reference = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const viewport = host.current;
    const frame = reference.current;
    if (!viewport || !frame) return;
    const shell = viewport.closest(".app")?.querySelector<HTMLElement>(".workspace")
      ?? document.querySelector<HTMLElement>(".workspace");
    const preset = mode === "current" ? null : presets[mode];

    function fit() {
      if (!viewport || !frame) return;
      const width = preset?.width ?? window.innerWidth;
      const height = preset?.height ?? window.innerHeight;
      const scrollbar = window.innerWidth - document.documentElement.clientWidth;
      frame.style.setProperty("--preview-workspace-width", preset
        ? `calc(${width - scrollbar}px - var(--navigation-${preset.sidebar}))`
        : `${shell?.getBoundingClientRect().width || width}px`);
      frame.style.setProperty("--catalog-viewport-unit", `${width / 100}px`);
      frame.style.setProperty("--banner-viewport-unit", `${height / 100}px`);
      const frameStyle = getComputedStyle(frame);
      const frameWidth = parseFloat(frameStyle.width);
      const frameHeight = parseFloat(frameStyle.height);
      if (!frameWidth || !frameHeight || !viewport.clientWidth) return;
      const scale = Math.min(1, viewport.clientWidth / frameWidth);
      frame.style.setProperty("--preview-scale", String(scale));
      viewport.style.blockSize = `${frameHeight * scale}px`;
    }

    fit();
    window.addEventListener("resize", fit);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(viewport);
    observer?.observe(frame);
    if (shell && !preset) observer?.observe(shell);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [mode]);

  return (
    <>
      <label className="field">
        <span>{panoramic ? entryDesign.panoramaFormat : copy.previewFormat}</span>
        <select value={mode} onChange={(event) => setMode(event.currentTarget.value as PreviewMode)}>
          {modes.map((value) => <option key={value} value={value}>{copy.previewModes[value]}</option>)}
        </select>
      </label>
      <div ref={host} className={panoramic ? "banner-preview panorama-preview" : "banner-preview"} role="group" aria-label={label}>
        <div ref={reference} className="banner-preview__reference">{children}</div>
      </div>
    </>
  );
}
