import { useState, type ReactNode } from "react";
import { Cover } from "../../components/Cover";
import { CompactRating } from "../../components/CompactRating";
import { useLocale } from "../../locales/locale";
import type { Content } from "../../services/content";
import type { WatchSession } from "../../services/watch";
import { useImageSource } from "../../services/images";
import { CollapsibleDescription } from "./CollapsibleDescription";
import { EntryActions } from "./EntryActions";

export function ContentDetail({ item, category, seriesCover, seriesPanorama, controls, media, notice, busy, onBack, onEdit, onDelete }: {
  item: Content;
  category: string | undefined;
  seriesCover: string | null;
  seriesPanorama: string | null;
  controls: ReactNode;
  media: ReactNode;
  notice: ReactNode;
  busy: boolean;
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useLocale();
  const copy = t.content;
  const [failed, setFailed] = useState<string[]>([]);
  const art = [item.coverKey, seriesPanorama, seriesCover].find((key): key is string => !!key && !failed.includes(key));
  const source = useImageSource(art, art === seriesPanorama ? "panorama" : "detail");
  const status = item.watch.session.status;
  return (
    <div className="content-detail">
      <div className="content-detail__intro">
        <div className="content-detail__art" aria-hidden="true">
          {art && <img key={art} alt="" src={source} decoding="async" onError={() => setFailed((keys) => [...keys, art])} />}
        </div>
        <div className="content-detail__frame">
          <button className="text-button content-detail__back" type="button" disabled={busy} onClick={onBack}>
            <span aria-hidden="true">←</span> {t.seriesDetail.back}
          </button>
          <div className="content-detail__overview">
            <header className="content-detail__header">
              <Cover coverKey={item.coverKey} variant="detail" eager />
              <div className="content-detail__info">
                <h1 id="content-title" tabIndex={-1}>{item.title}</h1>
                <p className="content-card__meta">{[category, item.releaseYear].filter((value) => value != null).join(" · ")}</p>
                <div className="content-detail__meta">
                  <span className="content-detail__status" data-state={status}>{t.watch.states[status]}</span>
                  <CompactRating value={item.watch.ratingTenths === null ? null : item.watch.ratingTenths / 10} />
                </div>
                <div className="content-detail__actions">
                  <button type="button" disabled={busy} onClick={onEdit}>{copy.edit}</button>
                  <EntryActions label={copy.moreActions} group="detail-actions">
                    <button type="button" className="danger" disabled={busy} onClick={onDelete}>{copy.remove}</button>
                  </EntryActions>
                </div>
                {notice}
              </div>
            </header>
            <section className="content-detail__progress" aria-labelledby="content-progress">
              <h2 id="content-progress">{t.entryDesign.tracking}</h2>
              {controls}
              <WatchDates session={item.watch.session} />
            </section>
          </div>
        </div>
      </div>
      <div className="content-detail__frame content-detail__body">
        {item.description && <section className="content-detail__text"><h2>{copy.description}</h2>
          <CollapsibleDescription text={item.description} />
        </section>}
        {item.opinion && <section className="content-detail__text"><h2>{copy.opinion}</h2><p>{item.opinion}</p></section>}
        {media}
      </div>
    </div>
  );
}

function WatchDates({ session }: { session: WatchSession }) {
  const { t, date } = useLocale();
  const copy = t.watch;
  if (!session.startedOn && !session.finishedOn) return null;
  return (
    <dl className="watch-dates">
      {session.startedOn && <div><dt>{copy.startedOn}</dt><dd><time dateTime={session.startedOn}>{date(session.startedOn)}</time></dd></div>}
      {session.finishedOn && <div><dt>{copy.finishedOn}</dt><dd><time dateTime={session.finishedOn}>{date(session.finishedOn)}</time></dd></div>}
    </dl>
  );
}
