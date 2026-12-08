import { useEffect, useState } from "react";
import { useLocale } from "../../locales/locale";
import type { LinkedEntry } from "../../services/mediaLinks";
import { LinkGrid, type LinkCardActions } from "./LinkCards";
import { indexLinks, matchingLinks } from "./linkFilters";

export type RecentLink = { link: LinkedEntry; openedAt: number };
function relativeDate(openedAt: number, now: number, language: string, justNow: string) {
  const elapsed = Math.max(0, now - openedAt);
  const day = (instant: number) => {
    const date = new Date(instant);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  };
  const days = Math.max(0, (day(now) - day(openedAt)) / 86400000);
  if (elapsed < 60000) return justNow;
  const format = new Intl.RelativeTimeFormat(language, { numeric: days === 1 ? "auto" : "always" });
  if (days >= 365) return format.format(-Math.floor(days / 365), "year");
  if (days >= 30) return format.format(-Math.floor(days / 30), "month");
  if (days >= 7) return format.format(-Math.floor(days / 7), "week");
  if (days >= 1) return format.format(-days, "day");
  if (elapsed >= 3600000) return format.format(-Math.floor(elapsed / 3600000), "hour");
  return format.format(-Math.floor(elapsed / 60000), "minute");
}

export function RecentLinks({ history, query, categoryIds, actions, unavailable, historyActions, now }: {
  history: RecentLink[];
  query: string;
  categoryIds: number[];
  actions: LinkCardActions;
  unavailable: boolean;
  historyActions?: { forget: (id: number) => void; clear: () => void };
  now?: number;
}) {
  const { t, language } = useLocale();
  const [clock, setClock] = useState(Date.now);
  const updateClock = now === undefined && history.length > 0;
  useEffect(() => {
    if (!updateClock) return;
    const tick = () => setClock(Date.now());
    const interval = window.setInterval(tick, 15000);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", tick);
    };
  }, [updateClock]);
  const dates = new Map<number, { dateTime: string; label: string }>();
  const latest: LinkedEntry[] = [];
  const ordered = [...history].sort((a, b) => b.openedAt - a.openedAt || a.link.id - b.link.id);
  for (const entry of ordered) {
    if (latest.length === 20) break;
    if (dates.has(entry.link.id)) continue;
    latest.push(entry.link);
    dates.set(entry.link.id, {
      dateTime: new Date(entry.openedAt).toISOString(),
      label: relativeDate(entry.openedAt, now ?? clock, language, t.linkLibrary.justNow),
    });
  }
  const links = matchingLinks(indexLinks(latest), query, categoryIds);
  return <>
    {latest.length > 0 && historyActions && <div className="links-history-actions">
      <button type="button" disabled={unavailable} onClick={historyActions.clear}>{t.linkLibrary.clearHistory}</button>
    </div>}
    {links.length > 0 ? <LinkGrid links={links} actions={actions} unavailable={unavailable}
      dates={dates} onForget={historyActions?.forget} /> : <section className="library__empty">
      <h2>{latest.length === 0 ? t.linkLibrary.noRecents : t.linkLibrary.noMatches}</h2>
      {latest.length === 0 && <p>{t.linkLibrary.recentsHint}</p>}
    </section>}
  </>;
}
