import { convertFileSrc } from "@tauri-apps/api/core";
import type { ImgHTMLAttributes, ReactNode } from "react";
import { CompactRating } from "../../components/CompactRating";
import { InterfaceIcon } from "../../components/InterfaceIcon";
import { useLocale } from "../../locales/locale";
import "./banner.css";

export const bannerSource = (key: string) => convertFileSrc(key, "mylist-cover") + "?variant=banner";
export const MAX_HOME_BANNERS = 10;

export function BannerImage({ x, y, ...image }: Pick<ImgHTMLAttributes<HTMLImageElement>,
  "src" | "onLoad" | "onError" | "onTransitionEnd"> & { x: number; y: number; active?: boolean }) {
  const { active = true, ...props } = image;
  return <img {...props} alt="" decoding="async" className="home-banner__image" data-active={active}
    style={{ objectPosition: x + "% " + y + "%", transformOrigin: x + "% " + y + "%" }} />;
}

export function BannerFrame({ title, average, art, controls, genres, onOpen, disabled = false }: {
  title: string;
  average: number | null;
  art: ReactNode;
  controls?: ReactNode;
  genres?: string;
  onOpen?: () => void;
  disabled?: boolean;
}) {
  const { t } = useLocale();
  const titleText = <span className="home-banner__title-text">{title}</span>;
  const action = <>{t.library.open} <InterfaceIcon name="arrow" /></>;
  return (
    <div className="home-banner__frame">
      <div className="home-banner__art" aria-hidden="true">{art}</div>
      <div className="home-banner__foreground">
        <div className="home-banner__caption">
          <div className="home-banner__title">
            {onOpen ? <button type="button" onClick={onOpen} disabled={disabled} title={title}>{titleText}</button>
              : <span className="home-banner__static-title">{titleText}</span>}
          </div>
          <div className="home-banner__score">
            <CompactRating value={average} average />
            {genres && <span className="home-banner__genres" title={genres}>{genres}</span>}
          </div>
          {onOpen ? <button className="home-banner__open" type="button" disabled={disabled}
            aria-label={t.library.open + " · " + title} onClick={onOpen}>{action}</button>
            : <span className="home-banner__open">{action}</span>}
        </div>
        {controls}
      </div>
    </div>
  );
}

export function BannerControls({ slides, index, auto = true, navigation }: {
  slides: readonly { id: number; title: string }[];
  index: number;
  auto?: boolean;
  navigation?: {
    disabled: boolean;
    onSelect: (id: number) => void;
    onStep: (direction: 1 | -1) => void;
    onToggle: () => void;
    onHover: (hovered: boolean) => void;
  };
}) {
  const { t: { homeBanner: copy } } = useLocale();
  if (slides.length < 2) return null;
  const controls = [
    { label: copy.previous, icon: "previous", activate: () => navigation?.onStep(-1) },
    { label: auto ? copy.pause : copy.resume, icon: auto ? "pause" : "continueWatching", activate: navigation?.onToggle },
    { label: copy.next, icon: "next", activate: () => navigation?.onStep(1) },
  ] as const;
  return (
    <div className="home-banner__controls" aria-hidden={!navigation || undefined}
      onMouseEnter={navigation && (() => navigation.onHover(true))}
      onMouseLeave={navigation && (() => navigation.onHover(false))}>
      <div className="home-banner__dots">
        {slides.map(({ id, title }, position) => navigation
          ? <button key={id} className="home-banner__control" type="button" aria-label={copy.select(title)}
            aria-current={index === position ? "true" : undefined} data-current={index === position}
            disabled={navigation.disabled} onClick={() => navigation.onSelect(id)} />
          : <span key={id} className="home-banner__control" data-current={index === position} />)}
      </div>
      <div className="home-banner__navigation">
        <span className="home-banner__position">{copy.position(index + 1, slides.length)}</span>
        {controls.map(({ label, icon, activate }) => navigation
          ? <button key={icon} className="home-banner__control" type="button" aria-label={label} title={label}
            disabled={navigation.disabled} onClick={activate}><InterfaceIcon name={icon} /></button>
          : <span key={icon} className="home-banner__control"><InterfaceIcon name={icon} /></span>)}
      </div>
    </div>
  );
}
