import { invoke } from "@tauri-apps/api/core";
import type { SeriesContents } from "./content";

export type WatchStatus = "to_watch" | "watching" | "finished";
type Progress = { totalEpisodes: number | null; watchedEpisodes: number };

export type WatchSession = {
  id: number;
  watchedEpisodes: number;
  status: WatchStatus;
  startedOn: string | null;
  finishedOn: string | null;
};

export type WatchSnapshot = {
  session: WatchSession;
  totalEpisodes: number | null;
  ratingTenths: number | null;
};

export type WatchAction =
  | { kind: "step"; delta: -1 | 1 }
  | { kind: "set_status"; status: WatchStatus; resetProgress: boolean }
  | { kind: "edit"; progress: Progress | null; ratingTenths: number | null; startedOn: string | null; finishedOn: string | null };

export const updateWatch = (seriesId: number, contentId: number, sessionId: number, action: WatchAction) =>
  invoke<SeriesContents>("watch_update", { input: { seriesId, contentId, sessionId, action } });
