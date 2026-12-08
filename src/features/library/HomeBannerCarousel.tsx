import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "../../locales/locale";
import type { Banner, Series } from "../../services/catalog";
import { useImageSource } from "../../services/images";
import { BannerControls, BannerFrame, BannerImage, MAX_HOME_BANNERS } from "./BannerFrame";
import { useBannerWindowVisibility } from "./useBannerWindowVisibility";

type Slide = Pick<Series, "id" | "title" | "ratingAverage" | "genreIds"> & { banner: Banner };
const slideTime = 5_000;
const motionQuery = "(prefers-reduced-motion: reduce)";

function CarouselImage({ imageKey, onUnload, ...props }: Omit<Parameters<typeof BannerImage>[0], "src"> & {
  imageKey: string;
  onUnload: (key: string) => void;
}) {
  useEffect(() => () => onUnload(imageKey), [imageKey, onUnload]);
  return <BannerImage {...props} src={useImageSource(imageKey, "home")} />;
}

function updateSelection(current: number[], eligible: Map<number, Slide>, shuffled: number[]) {
  const kept = current.filter((id) => eligible.has(id));
  if (kept.length === current.length && (kept.length === MAX_HOME_BANNERS || kept.length === eligible.size)) {
    return current;
  }
  return kept.concat(shuffled.filter((id) => !kept.includes(id)).slice(0, MAX_HOME_BANNERS - kept.length));
}

export function HomeBannerCarousel({ series, genreNames, visible, suspended, onOpen }: {
  series: Series[] | undefined;
  genreNames?: ReadonlyMap<number, string>;
  visible: boolean;
  suspended: boolean;
  onOpen: (id: number) => void;
}) {
  const { t } = useLocale();
  const copy = t.homeBanner;
  const region = useRef<HTMLElement>(null);
  const [selection, setSelection] = useState<number[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [targetId, setTargetId] = useState<number | null>(null);
  const [outgoingKey, setOutgoingKey] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Set<string>>(() => new Set());
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const [started, setStarted] = useState(false);
  const [inViewport, setInViewport] = useState(true);
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState !== "hidden");
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [reduced, setReduced] = useState(() => window.matchMedia?.(motionQuery).matches ?? false);
  const [autoPreference, setAutoPreference] = useState<boolean | null>(null);
  const auto = autoPreference ?? !reduced;
  const forgetImage = useCallback((key: string) => {
    setLoaded((current) => {
      if (!current.has(key)) return current;
      const remaining = new Set(current);
      remaining.delete(key);
      return remaining;
    });
  }, []);

  const eligible = useMemo(() => {
    const result = new Map<number, Slide>();
    for (const item of series ?? []) {
      const { id, title, ratingAverage, genreIds, banner } = item;
      if (banner && !failed.has(banner.key)) result.set(id, { id, title, ratingAverage, genreIds, banner });
    }
    return result;
  }, [series, failed]);

  useEffect(() => {
    if (!series) return;
    const shuffled = [...eligible.keys()];
    for (let remaining = shuffled.length; remaining > 1; --remaining) {
      const pick = Math.floor(Math.random() * remaining);
      [shuffled[remaining - 1], shuffled[pick]] = [shuffled[pick], shuffled[remaining - 1]];
    }
    setSelection((current) => updateSelection(current, eligible, shuffled));
  }, [eligible, series]);

  useEffect(() => {
    if (visible) setStarted(true);
    else {
      setHovered(false);
      setFocused(false);
      setOutgoingKey(null);
    }
  }, [visible]);

  const slides = selection.flatMap((id) => eligible.get(id) ?? []);
  const active = slides.find((slide) => slide.id === activeId) ?? slides[0];
  const target = slides.find((slide) => slide.id === targetId);
  const index = active ? slides.indexOf(active) : -1;
  const next = slides.length > 1 ? slides[(index + 1) % slides.length] : undefined;
  const nativeVisible = useBannerWindowVisibility(visible && slides.length > 1);
  const hasImage = !!active && loaded.has(active.banner.key);
  const renderVisible = visible && hasImage;
  const canAdvance = visible && nativeVisible && pageVisible && inViewport && !suspended;

  useEffect(() => {
    if (targetId !== null && !target) setTargetId(null);
    if (target && loaded.has(target.banner.key) && canAdvance) {
      if (target !== active) setOutgoingKey(reduced ? null : active?.banner.key ?? null);
      setActiveId(target.id);
      setTargetId(null);
    } else if (active && active.id !== activeId) {
      setActiveId(active.id);
    }
  }, [active, activeId, canAdvance, loaded, reduced, target, targetId]);

  useEffect(() => {
    const visibility = () => setPageVisible(document.visibilityState !== "hidden");
    const motion = window.matchMedia?.(motionQuery);
    const changeMotion = () => {
      const reduced = motion?.matches ?? false;
      setReduced(reduced);
      if (reduced) setOutgoingKey(null);
    };
    document.addEventListener("visibilitychange", visibility);
    motion?.addEventListener("change", changeMotion);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      motion?.removeEventListener("change", changeMotion);
    };
  }, []);

  useEffect(() => {
    if (!renderVisible || !region.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setInViewport(entry.isIntersecting));
    observer.observe(region.current);
    return () => observer.disconnect();
  }, [renderVisible]);

  const rotating = slides.length > 1 && auto && hasImage && canAdvance && !focused && !hovered && targetId === null;
  const nextId = next?.id;
  useEffect(() => {
    if (!rotating || nextId === undefined) return;
    const timeout = window.setTimeout(() => setTargetId(nextId), slideTime);
    return () => window.clearTimeout(timeout);
  }, [rotating, nextId, activeId]);

  if (!active || !started) return null;

  function imageFailed(key: string) {
    setFailed((current) => current.has(key) ? current : new Set(current).add(key));
  }

  async function ready(image: HTMLImageElement, key: string) {
    const source = image.src;
    try {
      await image.decode?.();
      if (image.isConnected) setLoaded((current) => current.has(key) ? current : new Set(current).add(key));
    } catch {
      if (image.isConnected && image.src === source) imageFailed(key);
    }
  }

  function step(direction: 1 | -1) {
    const origin = target ? slides.indexOf(target) : index;
    setTargetId(slides[(origin + direction + slides.length) % slides.length].id);
  }

  return (
    <section ref={region} className="home-banner" aria-label={copy.region} hidden={!renderVisible}
      onFocus={() => setFocused(true)} onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}>
      <BannerFrame title={active.title} average={active.ratingAverage} disabled={suspended}
        genres={active.genreIds.flatMap((id) => genreNames?.get(id) ?? []).join(" · ")}
        onOpen={() => onOpen(active.id)}
        art={slides.filter((slide) => slide === active || slide === next || slide === target || slide.banner.key === outgoingKey)
          .map(({ id, banner: { key, x, y } }) => <CarouselImage key={key} imageKey={key} x={x} y={y} onUnload={forgetImage}
            active={id === active.id} onLoad={(event) => void ready(event.currentTarget, key)}
            onTransitionEnd={(event) => {
              if (event.propertyName === "opacity") setOutgoingKey((current) => current === key ? null : current);
            }}
            onError={() => imageFailed(key)} />)}
        controls={<BannerControls slides={slides} index={index} auto={auto} navigation={{
          disabled: suspended, onSelect: setTargetId, onStep: step, onToggle: () => setAutoPreference(!auto), onHover: setHovered,
        }} />}
      />
    </section>
  );
}
