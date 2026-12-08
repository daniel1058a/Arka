import { Cover } from "../../components/Cover";
import { CompactRating } from "../../components/CompactRating";
import { useLocale } from "../../locales/locale";
import { type CatalogError } from "../../services/catalog";
import { readContinueWatching, type ContinueItem } from "../../services/insights";
import type { MediaLink } from "../../services/mediaLinks";
import { EpisodeProgress } from "../content/WatchControls";
import { MediaLinkActions } from "../content/MediaLinkActions";
import { useInsights } from "./useInsights";
import "./continue.css";

export function ContinueWatching({ revision, busy, writeError, onStep, onOpen, onFavorite }: {
  revision: object | null;
  busy: boolean;
  writeError: CatalogError | null;
  onStep: (item: ContinueItem, delta: -1 | 1) => void;
  onOpen: (item: ContinueItem) => void;
  onFavorite: (item: ContinueItem, link: MediaLink) => Promise<void>;
}) {
  const { t } = useLocale();
  const { data, ready, error, retry } = useInsights(readContinueWatching, revision);
  const unavailable = busy || !ready || !!error || revision === null;
  const notice = error ?? writeError;
  return (
    <main className="library continue-view" aria-labelledby="continue-title">
      <header className="library__header"><div>
        <h1 id="continue-title">{t.navigation.continueWatching}</h1><p>{t.insights.continueDescription}</p>
      </div></header>
      {notice && <div className="catalog-notice">
        <p role="alert" className="catalog-error">{t.library.errors[notice]}</p>
        {error && <button type="button" onClick={retry}>{t.storage.retry}</button>}
      </div>}
      {!data && !error && <p className="catalog-notice" role="status">{t.insights.loading}</p>}
      {data?.length === 0 && <section className="library__empty">
        <h2>{t.insights.emptyContinue}</h2><p>{t.insights.emptyContinueHint}</p>
      </section>}
      {!!data?.length && <ul className="content-list continue-list" aria-busy={busy || (!ready && !error)}>
        {data.map((item) => <li className="content-card continue-card" key={item.id}>
          <Cover coverKey={item.coverKey} />
          <div className="content-card__body">
            <h3><button type="button" className="content-card__title" aria-label={t.content.open(item.title)}
              disabled={unavailable} onClick={() => onOpen(item)}>{item.title}<span aria-hidden="true" /></button></h3>
            <p className="content-card__meta">{item.seriesTitle} · {item.category}</p>
            <div className="continue-card__meta">
              <span className="continue-card__status">{t.watch.states.watching}</span>
              <CompactRating value={item.ratingTenths === null ? null : item.ratingTenths / 10} />
            </div>
            <div className="continue-card__progress">
              <EpisodeProgress seen={item.watchedEpisodes} totalEpisodes={item.totalEpisodes} busy={unavailable}
                primaryIncrement onStep={(delta) => onStep(item, delta)} />
            </div>
            <MediaLinkActions links={item.mediaLinks} busy={unavailable} onFavorite={(link) => onFavorite(item, link)} />
          </div>
        </li>)}
      </ul>}
    </main>
  );
}
