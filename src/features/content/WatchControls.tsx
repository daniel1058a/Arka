import { useId, type CSSProperties } from "react";
import { CompactRating } from "../../components/CompactRating";
import { IconButton } from "../../components/IconButton";
import { useLocale } from "../../locales/locale";
import type { WatchSnapshot, WatchStatus } from "../../services/watch";

export const watchStatuses = ["to_watch", "watching", "finished"] as const;

export function WatchControls({ watch, busy, onStep, onStatus, onEdit, detail = false }: {
  watch: WatchSnapshot;
  busy: boolean;
  onStep: (delta: -1 | 1) => void;
  onStatus: (status: WatchStatus) => void;
  onEdit: () => void;
  detail?: boolean;
}) {
  const { t } = useLocale();
  const copy = t.watch;
  const { session, totalEpisodes, ratingTenths } = watch;
  const statusId = useId();
  return (
    <div className="watch" data-detail={detail}>
      <div className="watch__meta">
        <label htmlFor={statusId}>{copy.status}</label>
        <select id={statusId} value={session.status} data-status={session.status} disabled={busy}
          onChange={(event) => onStatus(event.target.value as WatchStatus)}>
          {watchStatuses.map((status) => <option key={status} value={status}>{copy.states[status]}</option>)}
        </select>
        {!detail && <CompactRating value={ratingTenths === null ? null : ratingTenths / 10} />}
      </div>
      <div className="watch__episodes">
        <EpisodeProgress seen={session.watchedEpisodes} totalEpisodes={totalEpisodes} busy={busy}
          onStep={onStep} primaryIncrement />
      </div>
      <div className="watch__actions">
        <button type="button" disabled={busy} onClick={onEdit}>{copy.edit}</button>
      </div>
    </div>
  );
}

export function EpisodeProgress({ seen, totalEpisodes, busy, onStep, primaryIncrement = false }: {
  seen: number;
  totalEpisodes: number | null;
  busy: boolean;
  onStep: (delta: -1 | 1) => void;
  primaryIncrement?: boolean;
}) {
  const { t } = useLocale();
  const copy = t.watch;
  return (
    <>
      <div className="watch__counter">
        <span>{copy.episodes(seen, totalEpisodes)}</span>
        <IconButton label={copy.decrement} disabled={busy || seen === 0} onClick={() => onStep(-1)}>−1</IconButton>
        <IconButton className={primaryIncrement ? "primary" : undefined}
          label={copy.increment} disabled={busy || seen >= (totalEpisodes ?? 4_294_967_295)} onClick={() => onStep(1)}>+1</IconButton>
      </div>
      {totalEpisodes !== null && <div className="watch__progress">
        <progress className="visually-hidden" aria-label={copy.progress} max={totalEpisodes} value={seen} />
        <span className="watch__progress-fill" aria-hidden="true"
          style={{ "--watch-fraction": Math.min(1, Math.max(0, seen / Math.max(1, totalEpisodes))) } as CSSProperties} />
      </div>}
    </>
  );
}
