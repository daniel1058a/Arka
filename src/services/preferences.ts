import { invoke } from "@tauri-apps/api/core";
import type { WatchStatus } from "./watch";
import type { Language } from "../locales/locale";

export type ContentFilters = { categoryId: number | null; status: WatchStatus | null };
export type CatalogFilters = {
  query: string;
  genreIds: number[];
  genreMode: "all" | "any";
  status: WatchStatus | null;
  favoriteOnly: boolean;
  sortBy: "title" | "rating" | "created" | "updated";
  direction: "asc" | "desc";
};

export type VisualPreferences = { coverSize: "small" | "medium" | "large"; language: Language };
export type LinkPreferences = {
  categoryIds: number[];
  favoriteOnly: boolean;
  sortBy: "name" | "series" | "created" | "updated" | "manual";
  direction: "asc" | "desc";
};
export type LinkSeriesSort = "title_asc" | "title_desc" | "count_desc" | "count_asc" | "recent_desc" | "recent_asc";
export type LinkViewPreferences = {
  favorites: Omit<LinkPreferences, "favoriteOnly" | "sortBy"> & { sortBy: Exclude<LinkPreferences["sortBy"], "manual"> };
  recent: { categoryIds: number[] };
  series: { categoryIds: number[]; sortBy: LinkSeriesSort };
};
export type Preferences = CatalogFilters & VisualPreferences & {
  theme: "dark" | "light" | "system";
  contentFilters: Record<string, ContentFilters>;
  links: LinkPreferences;
  linkViews: LinkViewPreferences;
};

export const defaultCatalogFilters: CatalogFilters = {
  query: "", genreIds: [], genreMode: "all", status: null, favoriteOnly: false,
  sortBy: "title", direction: "asc",
};
export const defaultContentFilters: ContentFilters = { categoryId: null, status: null };
export const defaultLinkPreferences: LinkPreferences = { categoryIds: [], favoriteOnly: false, sortBy: "manual", direction: "asc" };
export const defaultLinkViews: LinkViewPreferences = {
  favorites: { categoryIds: [], sortBy: "name", direction: "asc" },
  recent: { categoryIds: [] },
  series: { categoryIds: [], sortBy: "title_asc" },
};
export const defaultPreferences: Preferences = {
  ...defaultCatalogFilters, contentFilters: {}, links: defaultLinkPreferences, linkViews: defaultLinkViews,
  theme: "dark", coverSize: "medium", language: "es",
};

export async function accessPreferences(value: Preferences | null): Promise<Preferences> {
  const preferences = await invoke<Preferences>("catalog_preferences", {
    value: value ? { ...value, theme: "dark" } : null,
  });
  return { ...preferences, theme: "dark" };
}
