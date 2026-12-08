import { useState } from "react";
import { Cover } from "../../components/Cover";
import { InterfaceIcon } from "../../components/InterfaceIcon";
import { StarRating } from "../../components/StarRating";
import { useLocale } from "../../locales/locale";
import type { Series } from "../../services/catalog";
import { useImageSource } from "../../services/images";
import { watchStatuses } from "./WatchControls";
import { CollapsibleDescription } from "./CollapsibleDescription";
import "./entry.css";

type HeroSeries = Pick<Series, "title" | "coverKey" | "panoramaKey" | "description" | "contents" | "favorite">;

export function SeriesHero({ series, genreNames, average, actions, coverUrl, panoramaUrl }: {
  series: HeroSeries;
  genreNames: string[];
  average: number | null;
  actions?: { busy: boolean; onEdit: () => void; onFavorite: () => void };
  coverUrl?: string;
  panoramaUrl?: string;
}) {
  const { t, count } = useLocale();
  const copy = t.seriesDetail;
  const [failed, setFailed] = useState<string[]>([]);
  const backdrop = [panoramaUrl, series.panoramaKey, coverUrl, series.coverKey]
    .find((key): key is string => Boolean(key && !failed.includes(key)));
  const draftBackdrop = backdrop === panoramaUrl || backdrop === coverUrl;
  const persisted = useImageSource(draftBackdrop ? null : backdrop, backdrop === series.panoramaKey ? "panorama" : "detail");
  const backdropSrc = draftBackdrop ? backdrop : persisted;
  const counts = { to_watch: 0, watching: 0, finished: 0 };
  for (const { status } of series.contents) counts[status] += 1;
  const favoriteLabel = series.favorite ? t.library.unmarkFavorite : t.library.markFavorite;

  return (
    <header className="series-hero">
      <div className="series-hero__art" aria-hidden="true">
        {backdrop && <img key={backdrop} src={backdropSrc} alt="" decoding="async"
          onError={() => setFailed((keys) => [...keys, backdrop])} />}
      </div>
      <div className="series-hero__layout">
        <Cover coverKey={series.coverKey} imageUrl={coverUrl} variant="detail" eager />
        <div className="series-hero__info">
          {actions ? <h1 className="series-hero__title" id="series-title" tabIndex={-1}>{series.title}</h1>
            : <p className="series-hero__title">{series.title}</p>}
          {genreNames.length > 0 && <ul className="genre-tags" aria-label={t.library.genres}>
            {genreNames.map((name) => <li key={name}>{name}</li>)}
          </ul>}
          <StarRating value={average} />
          {series.description && <CollapsibleDescription text={series.description} preview={!actions} />}
          <ul className="series-hero__counts" aria-label={copy.statusSummary}>
            {watchStatuses.map((status) => <li key={status} data-state={status}>
              <strong>{count(counts[status])}</strong> {t.watch.states[status]}
            </li>)}
          </ul>
          <div className="series-hero__actions">
            {actions ? <>
              <button type="button" disabled={actions.busy} onClick={actions.onEdit}><InterfaceIcon name="edit" /> {t.library.edit}</button>
              <button type="button" className="favorite" aria-pressed={series.favorite} disabled={actions.busy} onClick={actions.onFavorite}>
                <InterfaceIcon name={series.favorite ? "favoriteFilled" : "favorites"} /> {favoriteLabel}
              </button>
            </> : <>
              <span className="series-hero__static-action">{t.library.edit}</span>
              <span className="series-hero__static-action favorite"><InterfaceIcon name={series.favorite ? "favoriteFilled" : "favorites"} /> {favoriteLabel}</span>
            </>}
          </div>
        </div>
      </div>
    </header>
  );
}
