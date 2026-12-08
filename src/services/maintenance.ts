import { invoke } from "@tauri-apps/api/core";

export type MaintenanceAction = "inspect" | "regenerate" | "open_folder";
export type MaintenanceError = "unavailable" | "database_check" | "open_folder";

type Check = "ok" | "issues" | "unavailable";
export type MaintenanceReport = {
  integrity: Check;
  relationships: Check;
  relationshipIssues: number | null;
  seriesCount: number | null;
  contentCount: number | null;
  referencesChecked: boolean;
  originals: { valid: number; missing: number; corrupt: number; inconsistent: number; unavailable: number };
  cache: { ready: number; missing: number; corrupt: number; possiblyObsolete: number;
    unavailable: number; regenerated: number; failed: number };
  canRegenerate: boolean;
  storage: { database: number; originals: number; optimized: number; automaticBackups: number; other: number; incomplete: boolean };
  lastBackup: string | null;
  backupsChecked: boolean;
};
type Outcome = { kind: "report"; report: MaintenanceReport } | { kind: "opened" };

export const libraryMaintenance = (action: MaintenanceAction) => invoke<Outcome>("library_maintenance", { action });

export function maintenanceError(error: unknown): MaintenanceError {
  if (typeof error === "object" && error !== null && "code" in error &&
    (error.code === "database_check" || error.code === "open_folder")) return error.code;
  return "unavailable";
}
