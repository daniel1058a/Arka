import { invoke } from "@tauri-apps/api/core";
import type { Placement, SeriesContents } from "./content";
import type { Term } from "./taxonomy";

export type MediaLink = {
  id: number;
  categoryId: number;
  categoryName: string;
  name: string;
  url: string;
  favorite: boolean;
};

export type LinkedEntry = MediaLink & {
  seriesId: number;
  seriesTitle: string;
  seriesCoverKey: string | null;
  contentId: number;
  contentTitle: string;
  contentCoverKey: string | null;
  contentCategoryName: string;
  contentOrder: number;
  linkOrder: number;
  globalOrder: number;
  createdAt: string | null;
  updatedAt: string | null;
};
export type LinkRecency = { id: number; openedAt: number };
export type LinkLibrary = { links: LinkedEntry[]; categories: Term[]; recency: LinkRecency[] };

export type MediaCategorySelection = { kind: "existing"; id: number } | { kind: "new"; name: string };
export type MediaLinkChange =
  | { kind: "save"; id: number | null; category: MediaCategorySelection; name: string; url: string; favorite: boolean; allowDuplicate: boolean }
  | { kind: "delete"; id: number }
  | { kind: "favorite"; id: number; favorite: boolean }
  | { kind: "move"; id: number; targetId: number; placement: Placement };

export const changeMediaLink = (seriesId: number, contentId: number, change: MediaLinkChange) =>
  invoke<SeriesContents>("media_link_change", { seriesId, contentId, change });
let recencyRevision = 0;
const recencyListeners = new Set<() => void>();

export function subscribeRecency(listener: () => void) {
  recencyListeners.add(listener);
  return () => { recencyListeners.delete(listener); };
}

export const getRecencyRevision = () => recencyRevision;

function notifyRecency() {
  recencyRevision++;
  for (const listener of recencyListeners) listener();
}

export async function openMediaLink(id: number) {
  const outcome = await invoke<"recorded" | "unchanged" | "history_unavailable">("media_link_open", { id });
  if (outcome === "recorded") notifyRecency();
  return outcome;
}

export async function listMediaLinks() {
  const version = getRecencyRevision();
  const library = await invoke<LinkLibrary>("media_link_library");
  return { ...library, recencyRevision: version };
}

export const listLinkRecency = () => invoke<LinkRecency[]>("media_link_recency", { change: null });
export async function changeLinkRecency(change: { kind: "forget"; id: number } | { kind: "clear" }) {
  await invoke<null>("media_link_recency", { change });
  notifyRecency();
}
export const reorderMediaLinks = (id: number, targetId: number, placement: Placement) =>
  invoke<void>("media_link_reorder", { id, targetId, placement });
