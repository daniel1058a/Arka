import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Cover } from "../../components/Cover";
import { useLocale } from "../../locales/locale";
import type { Banner } from "../../services/catalog";
import { useImageSource } from "../../services/images";
import type { LinkSeriesSort } from "../../services/preferences";
import { BannerImage } from "../library/BannerFrame";
import { LinkGrid, type LinkCardActions } from "./LinkCards";
import { sortLinkSeries, type LinkSeries } from "./linkFilters";

function SeriesArtwork({ banner, coverKey }: { banner?: Banner; coverKey: string | null }) {
  const [failed, setFailed] = useState(false);
  const source = useImageSource(failed ? undefined : banner?.key, "home");
  if (banner && source) return <div className="link-series-heading__banner" aria-hidden="true">
    <BannerImage src={source} x={banner.x} y={banner.y} onError={() => setFailed(true)} />
  </div>;
  if (!coverKey) return null;
  return <div className="link-series-heading__poster"><Cover coverKey={coverKey} /></div>;
}

export function SeriesLinks({ groups, matches, sortBy, seriesDates, selected, onSelected, banner, actions, unavailable }: {
  groups: Map<number, LinkSeries>;
  matches: Set<number>;
  sortBy: LinkSeriesSort;
  seriesDates: ReadonlyMap<number, number>;
  selected: number | null;
  onSelected: (id: number | null) => void;
  banner?: Banner;
  actions: LinkCardActions;
  unavailable: boolean;
}) {
  const { t, language } = useLocale();
  const copy = t.linkLibrary;
  const origin = useRef<{ id: number; top: number } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const grid = useRef<HTMLUListElement>(null);
  const current = selected === null ? undefined : groups.get(selected);
  const currentId = current?.id;
  const shown = useMemo(() => sortLinkSeries(
    [...groups.values()].filter((series) => matches.has(series.id)), sortBy, language, seriesDates,
  ), [groups, matches, sortBy, language, seriesDates]);

  useLayoutEffect(() => {
    if (currentId !== undefined) {
      heading.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    } else if (origin.current) {
      const { id, top } = origin.current;
      const button = grid.current?.querySelector<HTMLButtonElement>(`[data-series-id="${id}"]`);
      (button ?? document.getElementById("links-tab-series"))?.focus({ preventScroll: true });
      window.scrollTo(0, top);
      origin.current = null;
    }
  }, [currentId]);

  if (current) {
    const contents = [...current.contents.values()].sort((a, b) => a.order - b.order || a.id - b.id);
    return <>
      <header className="link-series-heading">
        <SeriesArtwork key={banner?.key ?? current.id} banner={banner} coverKey={current.coverKey} />
        <div className="link-series-heading__text">
          <button type="button" className="text-button link-series-heading__back" onClick={() => onSelected(null)}>
            <span aria-hidden="true">←</span> {copy.backToSeries}
          </button>
          <h2 ref={heading} tabIndex={-1}>{current.title}</h2>
          <p>{copy.linkCount(current.count)}</p>
          <button type="button" disabled={unavailable} onClick={() => actions.navigate(current.id)}>{copy.seriesPage}</button>
        </div>
      </header>
      {contents.map((content) => <section className="link-series-content" key={content.id} aria-labelledby={`link-content-${content.id}`}>
        <header>
          <h3 id={`link-content-${content.id}`}>{content.title}</h3>
          <p>{content.category}</p>
        </header>
        <LinkGrid links={content.links} actions={actions} unavailable={unavailable} />
      </section>)}
    </>;
  }

  if (shown.length === 0) return <section className="library__empty">
    <h2>{groups.size > 0 ? copy.noSeriesMatches : copy.noSeries}</h2>
  </section>;

  return <ul className="catalog-grid link-series-grid" ref={grid}>
    {shown.map((series) => <li key={series.id} className="series-card">
      <button type="button" className="link-series-card" data-series-id={series.id} onClick={() => {
        origin.current = { id: series.id, top: window.scrollY };
        onSelected(series.id);
      }}>
        <Cover coverKey={series.coverKey} />
        <span className="link-series-card__title">{series.title}</span>
        <span className="link-series-card__count">{copy.linkCount(series.count)}</span>
      </button>
    </li>)}
  </ul>;
}
