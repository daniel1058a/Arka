import type { Language } from "../../locales/locale";
import type { LinkedEntry, LinkLibrary, LinkRecency } from "../../services/mediaLinks";
import type { LinkPreferences, LinkSeriesSort } from "../../services/preferences";
import { normalizeSearch } from "../library/catalogFilters";

const collators = { es: new Intl.Collator("es"), en: new Intl.Collator("en") };

export function reconcileLinkLibrary<T extends LinkLibrary>(previous: T, next: T): T {
  const byId = new Map(previous.links.map((link) => [link.id, link]));
  const links = next.links.map((link) => {
    const prior = byId.get(link.id);
    return prior && (Object.keys(link) as (keyof LinkedEntry)[]).every((key) => link[key] === prior[key]) ? prior : link;
  });
  return {
    ...next,
    links: links.length === previous.links.length && links.every((link, index) => link === previous.links[index])
      ? previous.links : links,
  };
}

export function projectRecency(links: LinkedEntry[], recency: LinkRecency[]) {
  const byId = new Map(links.map((link) => [link.id, link]));
  const seriesDates = new Map<number, number>();
  const recent: { link: LinkedEntry; openedAt: number }[] = [];
  for (const { id, openedAt } of recency) {
    const link = byId.get(id);
    if (!link) continue;
    if (recent.length < 20) recent.push({ link, openedAt });
    seriesDates.set(link.seriesId, Math.max(seriesDates.get(link.seriesId) ?? 0, openedAt));
  }
  return { recent, seriesDates };
}

export function indexLinks(links: LinkedEntry[]) {
  return links.map((link) => ({
    link, titles: [link.name, link.seriesTitle, link.contentTitle].map(normalizeSearch),
  }));
}

export function filterLinks(index: ReturnType<typeof indexLinks>, query: string, filters: LinkPreferences, language: Language) {
  const result = matchingLinks(index, query, filters.categoryIds, filters.favoriteOnly);
  const direction = filters.direction === "asc" ? 1 : -1;
  const compare = collators[language].compare;
  return result.sort((a, b) => {
    switch (filters.sortBy) {
      case "manual": return a.globalOrder - b.globalOrder || a.id - b.id;
      case "name": return direction * compare(a.name, b.name) || a.id - b.id;
      case "series": return direction * compare(a.seriesTitle, b.seriesTitle) || a.id - b.id;
      case "created":
      case "updated": {
        const left = filters.sortBy === "created" ? a.createdAt : a.updatedAt;
        const right = filters.sortBy === "created" ? b.createdAt : b.updatedAt;
        if (!left || !right) return Number(!left) - Number(!right) || a.id - b.id;
        return direction * compare(left, right) || a.id - b.id;
      }
    }
  });
}

export function matchingLinks(index: ReturnType<typeof indexLinks>, query: string, categoryIds: number[], favoriteOnly = false) {
  const text = normalizeSearch(query);
  const categories = new Set(categoryIds);
  return index.filter(({ link, titles }) =>
    (!favoriteOnly || link.favorite) &&
    (!categories.size || categories.has(link.categoryId)) &&
    (!text || titles.some((title) => title.includes(text)))).map(({ link }) => link);
}

type LinkContent = { id: number; title: string; category: string; order: number; links: LinkedEntry[] };
export type LinkSeries = {
  id: number; title: string; coverKey: string | null; count: number; contents: Map<number, LinkContent>;
};

export function groupLinks(links: LinkedEntry[]) {
  const groups = new Map<number, LinkSeries>();
  for (const link of links) {
    let series = groups.get(link.seriesId);
    if (!series) {
      series = { id: link.seriesId, title: link.seriesTitle, coverKey: link.seriesCoverKey, count: 0, contents: new Map() };
      groups.set(series.id, series);
    }
    let content = series.contents.get(link.contentId);
    if (!content) {
      content = { id: link.contentId, title: link.contentTitle, category: link.contentCategoryName, order: link.contentOrder, links: [] };
      series.contents.set(content.id, content);
    }
    content.links.push(link);
    series.count++;
  }
  for (const series of groups.values()) {
    for (const content of series.contents.values()) {
      content.links.sort((a, b) => a.linkOrder - b.linkOrder || a.id - b.id);
    }
  }
  return groups;
}

export function sortLinkSeries(series: LinkSeries[], sortBy: LinkSeriesSort, language: Language, seriesDates: ReadonlyMap<number, number>) {
  const compareTitle = collators[language].compare;
  return series.sort((a, b) => {
    if (sortBy === "count_desc" && a.count !== b.count) return b.count - a.count;
    if (sortBy === "count_asc" && a.count !== b.count) return a.count - b.count;
    if (sortBy === "recent_desc" || sortBy === "recent_asc") {
      const left = seriesDates.get(a.id);
      const right = seriesDates.get(b.id);
      if (left === undefined || right === undefined) {
        const missing = Number(left === undefined) - Number(right === undefined);
        if (missing) return missing;
      } else if (left !== right) {
        return sortBy === "recent_desc" ? right - left : left - right;
      }
    }
    return (sortBy === "title_desc" ? -1 : 1) * compareTitle(a.title, b.title) || a.id - b.id;
  });
}
