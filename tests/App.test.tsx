import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";
import type { WatchSnapshot } from "../src/services/watch";
import { defaultPreferences, type Preferences } from "../src/services/preferences";
import type { Content, SeriesContents } from "../src/services/content";
import type { LinkedEntry, MediaLink, MediaLinkChange } from "../src/services/mediaLinks";
import type { MaintenanceReport } from "../src/services/maintenance";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
  convertFileSrc: (key: string) => "/thumbnail/" + key,
}));

const mockInvoke = vi.mocked(invoke);
const emptySeriesMetadata = { contents: [], createdAt: "", updatedAt: "", description: "", panoramaKey: null, banner: null, ratingAverage: null };

function initialWatch(id: number): WatchSnapshot {
  return {
    session: { id, watchedEpisodes: 0, status: "to_watch", startedOn: null, finishedOn: null },
    totalEpisodes: null, ratingTenths: null,
  };
}

// jsdom does not implement the native dialog methods used by WebView2.
Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
  close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
});

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (command) => (
    command === "storage_health" ? { schemaVersion: 10 } :
      command === "catalog_preferences" ? defaultPreferences : { series: [], genres: [] }
  ) as never);
});
afterEach(cleanup);

describe("MyList", () => {
  it.each([
    {
      language: "es", nav: "Navegación principal", tabs: "Pestañas abiertas", search: "Buscar series o contenidos",
      sections: ["Biblioteca", "Favoritos", "Continuar viendo", "Enlaces", "Estadísticas", "Configuración"],
    },
    {
      language: "en", nav: "Main navigation", tabs: "Open tabs", search: "Search series or entries",
      sections: ["Library", "Favorites", "Continue watching", "Links", "Statistics", "Settings"],
    },
  ])("shows the supported sections and leaves library search in control in $language", async ({ language, nav, tabs, search, sections }) => {
    mockInvoke.mockImplementation(async (command) => (
      command === "catalog_preferences" ? { ...defaultPreferences, language } :
        command === "storage_health" ? { schemaVersion: 10 } : { series: [], genres: [] }
    ) as never);
    render(<App />);
    const input = await screen.findByRole("searchbox", { name: search });
    const sidebar = within(screen.getByRole("navigation", { name: nav }));
    expect(sidebar.getAllByRole("button")).toEqual(sections.map((name) => sidebar.getByRole("button", { name })));
    expect(within(screen.getByRole("navigation", { name: tabs })).getAllByRole("button")).toHaveLength(1);
    input.focus();
    expect(fireEvent.keyDown(input, { key: "k", ctrlKey: true })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("keeps maintenance read-only until the user confirms regeneration", async () => {
    const report: MaintenanceReport = {
      integrity: "ok", relationships: "ok", relationshipIssues: 0, seriesCount: 1, contentCount: 0, referencesChecked: true,
      originals: { valid: 1, missing: 0, corrupt: 0, inconsistent: 0, unavailable: 0 },
      cache: { ready: 0, missing: 1, corrupt: 1, possiblyObsolete: 1, unavailable: 0, regenerated: 0, failed: 0 },
      storage: { database: 1024, originals: 500, optimized: 10, automaticBackups: 0, other: 0, incomplete: false },
      lastBackup: null, backupsChecked: true, canRegenerate: true,
    };
    mockInvoke.mockImplementation(async (command, args) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "catalog_taxonomy") return { genres: [], categories: [], mediaLinkCategories: [] } as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "backup_access") return { kind: "status", status: { automatic: false, lastSuccess: null } } as never;
      if (command === "library_maintenance") {
        const action = (args as { action: string }).action;
        if (action === "open_folder") return { kind: "opened" } as never;
        return { kind: "report", report: action === "inspect" ? report : {
          ...report, canRegenerate: false, cache: { ...report.cache, ready: 2, missing: 0, corrupt: 0, regenerated: 2 },
        } } as never;
      }
      return { series: [], genres: [] } as never;
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    fireEvent.click(screen.getByRole("button", { name: "Copias y mantenimiento" }));
    const panel = within(screen.getByRole("region", { name: "Diagnóstico y mantenimiento" }));
    fireEvent.click(panel.getByRole("button", { name: "Ejecutar diagnóstico" }));
    expect(await panel.findByText("Se encontraron problemas")).toBeTruthy();
    expect(panel.getByText("1 KiB")).toBeTruthy();
    const regenerate = panel.getByRole("button", { name: "Regenerar variantes" });
    fireEvent.click(regenerate);
    const confirmation = () => within(screen.getByRole("dialog", { name: "Confirmar regeneración de variantes" }));
    fireEvent.click(confirmation().getByRole("button", { name: "Cancelar" }));
    expect(mockInvoke).not.toHaveBeenCalledWith("library_maintenance", { action: "regenerate" });
    fireEvent.click(regenerate);
    fireEvent.click(confirmation().getByRole("button", { name: "Regenerar variantes" }));
    expect(await panel.findByText("2 variantes preparadas · 0 fallos")).toBeTruthy();
    expect(panel.getByText("Biblioteca íntegra")).toBeTruthy();
    expect(panel.queryByRole("button", { name: "Regenerar variantes" })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Abrir carpeta de almacenamiento" }));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("library_maintenance", { action: "open_folder" }));
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    expect(screen.queryByRole("region", { name: "Diagnóstico y mantenimiento" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copias y mantenimiento" }));
    expect(within(screen.getByRole("region", { name: "Diagnóstico y mantenimiento" })).getByText("Biblioteca íntegra")).toBeTruthy();
    expect(mockInvoke.mock.calls.filter(([command, args]) => command === "library_maintenance" &&
      (args as { action: string }).action === "inspect")).toHaveLength(1);
  });

  it("shares a link favorite between the global grid and its entry and guards manual ordering", async () => {
    const series = { ...emptySeriesMetadata, id: 1, title: "Órbita", coverKey: "series-poster", genreIds: [], favorite: false };
    const entry: Content = {
      id: 11, categoryId: 1, title: "Pilóto", coverKey: "entry-poster", description: "", opinion: "", releaseYear: null,
      watch: initialWatch(21), mediaLinks: [],
    };
    const categories = [{ id: 7, name: "OP", usage: 1 }, { id: 8, name: "Avance", usage: 1 }, { id: 9, name: "Vacía", usage: 0 }];
    let preferences = defaultPreferences;
    let links: LinkedEntry[] = [{
      id: 31, categoryId: 7, categoryName: "OP", name: "Tema", url: "https://example.com/tema", favorite: false,
      globalOrder: 0, createdAt: null, updatedAt: null,
      seriesId: 1, seriesTitle: series.title, seriesCoverKey: series.coverKey,
      contentId: entry.id, contentTitle: entry.title, contentCoverKey: entry.coverKey,
      contentCategoryName: "Temporada", contentOrder: 0, linkOrder: 0,
    }];
    links.push({ ...links[0], id: 32, categoryId: 8, categoryName: "Avance", name: "Avance oficial", globalOrder: 1,
      contentId: 12, contentTitle: series.title });
    const contents = () => ({ categories: [], mediaLinkCategories: categories, ratingAverage: null, updatedAt: "",
      items: [
        { ...entry, mediaLinks: links.filter((link) => link.contentId === entry.id) },
        { ...entry, id: 12, title: series.title, watch: initialWatch(22), mediaLinks: links.filter((link) => link.contentId === 12) },
      ] });
    mockInvoke.mockImplementation(async (command, args) => {
      if (command === "catalog_preferences") {
        const { value } = args as { value: Preferences | null };
        if (value) preferences = value;
        return preferences as never;
      }
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "media_link_library") return { links, categories } as never;
      if (command === "content_list") return contents() as never;
      if (command === "media_link_change") {
        const { change } = args as { change: MediaLinkChange };
        if (change.kind === "favorite") links = links.map((link) => link.id === change.id ? { ...link, favorite: change.favorite } : link);
        return contents() as never;
      }
      if (command === "media_link_open") return undefined as never;
      return { series: [series], genres: [] } as never;
    });
    const { container } = render(<App />);
    await screen.findByRole("heading", { name: series.title });
    const sidebar = within(screen.getByRole("navigation", { name: "Navegación principal" }));
    fireEvent.click(sidebar.getByRole("button", { name: "Enlaces" }));
    let grid = within(await screen.findByRole("main", { name: "Enlaces" }));
    fireEvent.click(grid.getByRole("tab", { name: "Todos" }));
    const card = () => grid.getByRole("button", { name: "Tema" }).closest("li")!;
    await grid.findByRole("button", { name: "Tema" });
    expect(within(card()).getByRole("button", { name: series.title })).toBeTruthy();
    expect(within(card()).getByRole("button", { name: entry.title })).toBeTruthy();
    const matchingCard = within(grid.getByRole("button", { name: "Avance oficial" }).closest("li")!);
    expect(matchingCard.getAllByText(series.title)).toHaveLength(1);
    expect(matchingCard.getByRole("button", { name: series.title })).toBeTruthy();
    const menu = matchingCard.getByLabelText("Acciones de «Avance oficial»").closest("details")!;
    menu.open = true;
    const openSeries = await within(menu).findByRole<HTMLButtonElement>("button", { name: "Abrir serie" });
    await waitFor(() => expect(openSeries.disabled).toBe(false));
    fireEvent.click(openSeries);
    await screen.findByRole("heading", { name: series.title });
    fireEvent.click(sidebar.getByRole("button", { name: "Enlaces" }));
    grid = within(await screen.findByRole("main", { name: "Enlaces" }));
    fireEvent.click(grid.getByRole("tab", { name: "Todos" }));
    await grid.findByRole("button", { name: "Tema" });
    expect(card().querySelector("img")?.getAttribute("src")).toContain("entry-poster");
    fireEvent.error(card().querySelector("img")!);
    expect(card().querySelector("img")?.getAttribute("src")).toContain("series-poster");
    expect(container.querySelectorAll('.links-grid [draggable="true"]')).toHaveLength(2);
    const query = grid.getByRole("searchbox");
    fireEvent.change(query, { target: { value: "PILOTO" } });
    expect(grid.getByRole("button", { name: "Tema" })).toBeTruthy();
    expect(container.querySelectorAll('.links-grid [draggable="true"]')).toHaveLength(0);
    fireEvent.change(query, { target: { value: "" } });
    const heart = within(card()).getByRole("button", { name: "Marcar «Tema» como favorito" });
    expect(heart.nextElementSibling).toBe(within(card()).getByTitle("Abrir"));
    expect(heart.textContent).toBe("♡");
    fireEvent.click(heart);
    expect((await grid.findByRole("button", { name: "Quitar «Tema» de favoritos" })).textContent).toBe("♥");
    expect(mockInvoke).not.toHaveBeenCalledWith("media_link_open", expect.anything());
    fireEvent.click(grid.getByRole("checkbox", { name: "Solo enlaces favoritos" }));
    expect(grid.queryByRole("button", { name: "Avance oficial" })).toBeNull();
    expect(preferences.links.favoriteOnly).toBe(true);
    fireEvent.click(within(card()).getByRole("button", { name: "Pilóto" }));
    const panel = within(await screen.findByRole("region", { name: "Enlaces multimedia" }));
    const detailHeart = panel.getByRole("button", { name: "Quitar «Tema» de favoritos" });
    expect(detailHeart.nextElementSibling).toBe(panel.getByRole("button", { name: "Abrir Tema en el navegador" }).parentElement);
    fireEvent.click(detailHeart);
    await panel.findByRole("button", { name: "Marcar «Tema» como favorito" });
    fireEvent.click(screen.getByRole("button", { name: "Volver a Enlaces" }));
    expect(await screen.findByText("Todavía no hay enlaces favoritos")).toBeTruthy();
  });

  it("changes language immediately, persists the choice and keeps user content unchanged", async () => {
    let preferences = { ...defaultPreferences };
    const item = { ...emptySeriesMetadata, id: 1, title: "Órbita", favorite: false, genreIds: [], coverKey: null,
      ratingAverage: 8.5 };
    mockInvoke.mockImplementation(async (command, args) => {
      if (command === "catalog_preferences") {
        const value = (args as { value?: Preferences }).value;
        if (value) preferences = value;
        return preferences as never;
      }
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "catalog_taxonomy") return { genres: [], categories: [], mediaLinkCategories: [] } as never;
      if (command === "backup_access") return { kind: "status", status: { automatic: false, lastSuccess: null } } as never;
      return { series: [item], genres: [] } as never;
    });
    const first = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Idioma" }), { target: { value: "en" } });
    fireEvent.click(screen.getByRole("button", { name: "Backups and maintenance" }));
    expect(screen.getByRole("heading", { name: "Backups and exports" })).toBeTruthy();
    expect(document.documentElement.lang).toBe("en");
    fireEvent.click(screen.getByRole("button", { name: "Library" }));
    expect(await screen.findByRole("heading", { name: "Órbita" })).toBeTruthy();
    expect(screen.getByText("Average 8.5/10")).toBeTruthy();
    expect(screen.getByText("★ 8.5/10")).toBeTruthy();
    expect(preferences.language).toBe("en");
    first.unmount();
    render(<App />);
    expect(await screen.findByRole("main", { name: "Library" })).toBeTruthy();
    expect(document.documentElement.lang).toBe("en");
  });

  it("requires explicit confirmation of a validated backup and reopens the restored preferences", async () => {
    let restored = false;
    let previewed = false;
    mockInvoke.mockImplementation(async (command, args) => {
      if (command === "catalog_preferences") return { ...defaultPreferences, language: restored ? "en" : "es" } as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "catalog_taxonomy") return { genres: [], categories: [], mediaLinkCategories: [] } as never;
      if (command === "backup_access") {
        const action = (args as { action: { kind: string; token?: string } }).action;
        if (action.kind === "preview") {
          previewed = true;
          return { kind: "preview", token: "validated", summary: { schemaVersion: 6, kind: "manual",
            createdAt: "2026-02-14T13:10:00Z", seriesCount: 4, contentCount: 8, imageCount: 3 } } as never;
        }
        if (action.kind === "restore") {
          if (!previewed || action.token !== "validated") throw new Error("invalid workflow");
          restored = true;
          return { kind: "restored" } as never;
        }
        return { kind: "status", status: { automatic: true, lastSuccess: null } } as never;
      }
      return { series: [], genres: [] } as never;
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    fireEvent.click(screen.getByRole("button", { name: "Copias y mantenimiento" }));
    fireEvent.click(screen.getByRole("button", { name: "Restaurar desde ZIP" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Confirmar restauración" }));
    expect(dialog.getByText(/sustituirá la biblioteca/)).toBeTruthy();
    expect(dialog.getByText("8")).toBeTruthy();
    expect(restored).toBe(false);
    fireEvent.click(dialog.getByRole("button", { name: "Restaurar biblioteca" }));
    expect(await screen.findByText("Library restored. A precautionary backup was saved.")).toBeTruthy();
    expect(restored).toBe(true);
  });

  it("opens chart selections in the library, preserves stored filters and opens ranked series", async () => {
    const pilot = { id: 11, title: "Piloto", categoryId: 1, releaseYear: null, description: "", opinion: "", coverKey: null, mediaLinks: [],
      watch: { ...initialWatch(21), ratingTenths: 99 } };
    const finale = { ...pilot, id: 12, title: "Final", categoryId: 2,
      watch: { ...initialWatch(22), ratingTenths: 100 } };
    const series = { ...emptySeriesMetadata, id: 1, title: "Órbita", genreIds: [1], coverKey: "poster", favorite: false,
      contents: [pilot, finale].map((item) => ({
        title: item.title, status: item.watch.session.status, categoryId: item.categoryId, ratingTenths: item.watch.ratingTenths,
      })) };
    const genres = Array.from({ length: 6 }, (_, index) => ({ id: index + 1, name: "Género " + (index + 1) }));
    mockInvoke.mockImplementation(async (command) => {
      if (command === "catalog_preferences") return { ...defaultPreferences, query: "búsqueda previa" } as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "content_list") return {
        items: [pilot, finale], mediaLinkCategories: [], categories: [{ id: 1, name: "Corto" }, { id: 2, name: "Temporada" }], ratingAverage: 9.95,
      } as never;
      if (command === "library_statistics") return {
        seriesCount: 1, contentCount: 2, favorites: 0, totalEpisodes: 0,
        average: 9.95, statuses: [{ label: "to_watch", count: 2 }],
        genres: genres.map(({ id, name }) => ({ id, label: name, count: 1 })),
        categories: [{ id: 1, label: "Corto", count: 1 }, { id: 2, label: "Temporada", count: 1 }],
        ratings: [{ label: "9", count: 1 }, { label: "10", count: 1 }],
        ranking: [{ id: 1, title: series.title, average: 9.95, coverKey: series.coverKey }],
      } as never;
      return { series: [series], genres } as never;
    });
    const { container } = render(<App />);
    const statistics = () => fireEvent.click(screen.getByRole("button", { name: "Estadísticas" }));
    statistics();
    const expand = await screen.findByRole("button", { name: "Ver los 6 géneros" });
    expect([...container.querySelectorAll(".insight-metrics dd")].map((value) => value.firstChild?.textContent))
      .toEqual(["1", "2", "0", "0", "9,95/10"]);
    expect(container.querySelectorAll(".genre-bars li")).toHaveLength(5);
    fireEvent.click(expand);
    expect(container.querySelectorAll(".genre-bars li")).toHaveLength(6);
    expect(screen.getByRole("button", { name: "Ver menos géneros" }).getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelectorAll(".histogram__marks li")).toHaveLength(10);
    expect(container.querySelector(".ranking-card img")?.getAttribute("src")).toBe("/thumbnail/poster");
    const category = screen.getByRole("button", { name: /Explorar Corto/ });
    fireEvent.focus(category);
    expect(document.querySelector(".insight-tooltip")?.textContent).toMatch(/Corto · 1 \(50\s?%\)/);
    expect(category.classList.contains("chart-highlight")).toBe(true);
    fireEvent.keyDown(category, { key: "Escape" });
    expect(document.querySelector(".insight-tooltip")).toBeNull();
    fireEvent.click(category);
    expect(screen.getByRole("main", { name: "Biblioteca" })).toBe(document.activeElement);
    fireEvent.click(await screen.findByRole("button", { name: "Abrir serie" }));
    await screen.findByRole("button", { name: "Ver detalle de Piloto" });
    expect(screen.queryByRole("button", { name: "Ver detalle de Final" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Quitar filtro de estadísticas" }));
    expect(screen.getByRole("button", { name: "Ver detalle de Final" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Volver a Biblioteca" }));
    fireEvent.click(screen.getByRole("button", { name: "Quitar filtro de estadísticas" }));
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("búsqueda previa");
    statistics();
    const rank = await screen.findByRole("button", { name: "Abrir serie Órbita" });
    fireEvent.click(rank);
    expect(screen.getByRole("heading", { name: "Órbita", level: 1 })).toBe(document.activeElement);
    expect(within(screen.getByRole("navigation", { name: "Pestañas abiertas" })).getAllByRole("button", { name: "Órbita" })).toHaveLength(1);
    expect(mockInvoke.mock.calls.filter(([command, args]) => command === "catalog_preferences" &&
      (args as { value?: unknown })?.value != null)).toHaveLength(0);
  });

  it("keeps empty dashboard charts and ranks readable without interactive zero values", async () => {
    mockInvoke.mockImplementation(async (command) => (
      command === "catalog_preferences" ? { ...defaultPreferences, theme: "light" } :
      command === "storage_health" ? { schemaVersion: 10 } :
      command === "library_statistics" ? {
        seriesCount: 0, contentCount: 0, favorites: 0, totalEpisodes: 0,
        average: null, statuses: [], genres: [], categories: [], ratings: [], ranking: [],
      } : { series: [], genres: [] }
    ) as never);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Estadísticas" }));
    const dashboard = within(await screen.findByRole("main", { name: "Estadísticas" }));
    expect(await dashboard.findByText(/Añade series y contenidos/)).toBeTruthy();
    expect(dashboard.getAllByText("Todavía no hay datos.")).toHaveLength(3);
    expect(dashboard.getAllByText("Todavía no hay calificaciones.")).toHaveLength(2);
    expect(dashboard.queryByRole("button", { name: /Explorar/ })).toBeNull();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("opens only the active watching result in its series tab and refreshes statistics after finishing it", async () => {
    const series = { ...emptySeriesMetadata, id: 1, title: "Órbita", genreIds: [], coverKey: null, favorite: true };
    const demoLink: MediaLink = { id: 31, name: "Tema", url: "https://example.com/op", favorite: false, categoryId: 1, categoryName: "OP" };
    const original = { ...initialWatch(21), totalEpisodes: 2 };
    const watching = { ...original.session, watchedEpisodes: 1, status: "watching" };
    let finished = false;
    const snapshot = () => ({ ...watching, watchedEpisodes: finished ? 2 : 1,
      status: finished ? "finished" : "watching" });
    const contents = () => ({ items: [{
      id: 11, title: "Piloto", categoryId: 1, releaseYear: null, description: "", opinion: "", coverKey: null, mediaLinks: [demoLink],
      watch: { ...original, session: snapshot() },
    }], mediaLinkCategories: [], categories: [{ id: 1, name: "Corto" }], ratingAverage: null });
    mockInvoke.mockImplementation(async (command) => {
      if (command === "catalog_preferences") return { ...defaultPreferences, contentFilters: {
        1: { categoryId: 2, status: "finished" },
      } } as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "content_list") return contents() as never;
      if (command === "media_link_open") return "recorded" as never;
      if (command === "watch_update") { finished = true; return contents() as never; }
      if (command === "continue_watching") return (finished ? [] : [{
        id: 11, seriesId: 1, seriesTitle: "Órbita", title: "Piloto", category: "Corto",
        coverKey: null, sessionId: 21, watchedEpisodes: 1, totalEpisodes: 2, ratingTenths: 95, mediaLinks: [demoLink],
      }]) as never;
      if (command === "library_statistics") return {
        seriesCount: 1, contentCount: 2, favorites: 1, totalEpisodes: finished ? 2 : 1, average: 9.5,
        statuses: [{ label: snapshot().status, count: 1 }], genres: [{ id: 1, label: "Drama", count: 1 }],
        categories: [{ id: 1, label: "Corto", count: 2 }], ranking: [{ id: 1, title: "Órbita", average: 9.5, coverKey: null }],
        ratings: [{ label: "9", count: 1 }],
      } as never;
      return { series: [series], genres: [] } as never;
    });
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "Estadísticas" }));
      await waitFor(() => expect(screen.getByText("Episodios vistos", { selector: "dt" }).nextElementSibling?.textContent).toBe("1"));
      expect(screen.getByRole("heading", { name: "Distribución de calificaciones" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Continuar viendo" }));
      const item = await screen.findByRole("button", { name: "Ver detalle de Piloto" });
      await waitFor(() => expect((item as HTMLButtonElement).disabled).toBe(false));
      expect(screen.getByText("Órbita · Corto")).toBeTruthy();
      expect(screen.getByText("Mirando")).toBeTruthy();
      expect(screen.getByRole("progressbar", { name: "Progreso de episodios" }).getAttribute("value")).toBe("1");
      fireEvent.click(screen.getByRole("button", { name: "OP · Abrir Tema en el navegador" }));
      await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("media_link_open", { id: 31 }));
      fireEvent.click(item);
      expect(await screen.findByRole("heading", { name: "Piloto", level: 1 })).toBe(document.activeElement);
      expect(screen.queryByRole("heading", { name: "Historial de visualización" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Abrir Tema en el navegador" }));
      await waitFor(() => expect(mockInvoke.mock.calls.filter(([command]) => command === "media_link_open")).toHaveLength(2));
      expect(mockInvoke.mock.calls.some(([command]) => command === "watch_update")).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Volver a Continuar viendo" }));
      const increment = await screen.findByRole("button", { name: "Sumar un episodio" });
      expect(increment.classList.contains("primary")).toBe(true);
      await waitFor(() => expect((increment as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(increment);
      expect(await screen.findByText("No tienes contenidos en curso")).toBeTruthy();
      expect(mockInvoke).toHaveBeenCalledWith("watch_update", {
        input: { seriesId: 1, contentId: 11, sessionId: 21, action: { kind: "step", delta: 1 } },
      });
      fireEvent.click(screen.getByRole("button", { name: "Estadísticas" }));
      await waitFor(() => expect(screen.getByText("Episodios vistos", { selector: "dt" }).nextElementSibling?.textContent).toBe("2"));
    } finally {
      scroll.mockRestore();
    }
  });

  it("shows the empty library and checks the local database", async () => {
    render(<App />);

    expect(screen.getByRole("navigation", { name: "Navegación principal" })).toBeTruthy();
    const library = within(screen.getByRole("main", { name: "Biblioteca" }));
    expect(library.getByRole("heading", { name: "Biblioteca", level: 1 })).toBeTruthy();
    expect(library.queryByText(/Tu colección personal/)).toBeNull();
    expect(screen.getByRole("button", { name: "Volver a Biblioteca" }).textContent).toBe("Biblioteca");
    expect(screen.getByText("Comprobando SQLite…")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Tu biblioteca está vacía" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Estadísticas" })).toBeTruthy();
    expect(await screen.findByText("SQLite disponible · Esquema 10")).toBeTruthy();
    expect(mockInvoke).toHaveBeenCalledWith("storage_health");
    expect(mockInvoke).toHaveBeenCalledWith("catalog_list");
  });

  it("shows a safe message for a storage error and can recheck", async () => {
    let healthCalls = 0;
    mockInvoke.mockImplementation(async (command) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command !== "storage_health") return { series: [], genres: [] } as never;
      if (++healthCalls === 1) throw { code: "migration_failed", message: "private/database.sqlite3" };
      return { schemaVersion: 10 } as never;
    });
    render(<App />);

    expect(await screen.findByText("No se pudo actualizar el esquema de la base de datos.")).toBeTruthy();
    expect(screen.queryByText(/private/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(within(screen.getByRole("contentinfo")).getByRole("status").textContent).toBe("Comprobando SQLite…");
    expect(await screen.findByText("SQLite disponible · Esquema 10")).toBeTruthy();
    expect(healthCalls).toBe(2);
  });

  it("does not display raw IPC error details", async () => {
    mockInvoke.mockImplementation(async (command) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "storage_health") throw "private/runtime/path";
      return { series: [], genres: [] } as never;
    });
    render(<App />);

    expect(await screen.findByText("No se pudo comprobar el almacenamiento local.")).toBeTruthy();
    expect(screen.queryByText(/private/)).toBeNull();
  });

  it("assigns a genre and explicitly confirms a duplicate", async () => {
    mockInvoke.mockImplementation(async (command, args) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "series_save") {
        const input = (args as { input: { allowDuplicate: boolean } }).input;
        if (!input.allowDuplicate) throw { code: "duplicate_title" };
        return { series: [{ id: 1, title: "My series", favorite: false, ...emptySeriesMetadata, coverKey: null, genreIds: [1] }],
          genres: [{ id: 1, name: "Drama" }] } as never;
      }
      return { series: [], genres: [] } as never;
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Añadir serie" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Título"), { target: { value: "My series" } });
    fireEvent.change(within(dialog).getByLabelText("Descripción general"), { target: { value: "Línea uno\nLínea dos" } });
    fireEvent.change(within(dialog).getByLabelText("Nombre del nuevo género"), { target: { value: "Drama" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Añadir género" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar" }));
    expect(await within(dialog).findByRole("alert")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar de todos modos" }));
    expect(await screen.findByRole("heading", { name: "My series" })).toBeTruthy();
    expect(screen.getByText("Sin portada")).toBeTruthy();
    expect(mockInvoke).toHaveBeenCalledWith("series_save", {
      input: {
        id: null, title: "My series", genres: ["Drama"], description: "Línea uno\nLínea dos",
        allowDuplicate: true, cover: { action: "keep" }, panorama: { action: "keep" },
      },
    });
  });

  it("shows favorites, confirms deletion and preserves the previous view on failure", async () => {
    const item = { id: 1, title: "My series", favorite: true, ...emptySeriesMetadata, coverKey: null, genreIds: [] };
    let favorite = item.favorite;
    mockInvoke.mockImplementation(async (command, args) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "series_delete") throw { code: "catalog_unavailable" };
      if (command === "content_list") return { items: [], mediaLinkCategories: [], categories: [], ratingAverage: null } as never;
      if (command === "series_favorite") favorite = (args as { favorite: boolean }).favorite;
      return { series: [{ ...item, favorite }], genres: [] } as never;
    });
    render(<App />);
    await screen.findByRole("heading", { name: "My series" });
    fireEvent.click(screen.getByRole("button", { name: "Favoritos" }));
    expect(screen.getByText("1 serie favorita")).toBeTruthy();
    const indicator = screen.getByRole("img", { name: "Serie favorita" });
    expect(indicator.tagName).toBe("SPAN");
    expect(indicator.tabIndex).toBe(-1);
    expect(screen.queryByRole("button", { name: "Quitar de favoritas" })).toBeNull();
    const menu = screen.getByLabelText("Acciones de «My series»");
    fireEvent.click(menu);
    const action = await screen.findByRole("button", { name: "Eliminar serie" });
    fireEvent.keyDown(action, { key: "Escape" });
    expect(menu.closest("details")?.open).toBe(false);
    expect(document.activeElement).toBe(menu);
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole("button", { name: "Eliminar serie" }));
    const dialog = screen.getByRole("dialog");
    expect(mockInvoke).not.toHaveBeenCalledWith("series_delete", { id: 1 });
    fireEvent.click(within(dialog).getByRole("button", { name: "Eliminar serie" }));
    expect(await within(dialog).findByRole("alert")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(screen.getByRole("heading", { name: "My series" })).toBeTruthy();
    expect(mockInvoke.mock.calls.some(([command]) => command === "series_favorite")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Abrir serie" }));
    fireEvent.click(await screen.findByRole("button", { name: "Quitar de favoritas" }));
    await screen.findByRole("button", { name: "Marcar como favorita" });
    expect(mockInvoke).toHaveBeenCalledWith("series_favorite", { id: 1, favorite: false });
    fireEvent.click(screen.getByRole("button", { name: "Volver a Favoritos" }));
    expect(await screen.findByText("Todavía no tienes favoritas")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    expect(await screen.findByRole("heading", { name: "My series" })).toBeTruthy();
    expect(screen.queryByRole("img", { name: "Serie favorita" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Abrir serie" }));
    fireEvent.click(await screen.findByRole("button", { name: "Marcar como favorita" }));
    await screen.findByRole("button", { name: "Quitar de favoritas" });
    expect(mockInvoke).toHaveBeenCalledWith("series_favorite", { id: 1, favorite: true });
    fireEvent.click(screen.getByRole("button", { name: "Volver a Biblioteca" }));
    expect(await screen.findByRole("img", { name: "Serie favorita" })).toBeTruthy();
  });

  it("keeps open series unique and removes the tab after a confirmed cascade", async () => {
    const first = { id: 1, title: "Primera", favorite: false, ...emptySeriesMetadata, coverKey: null, genreIds: [] };
    const second = { ...first, id: 2, title: "Segunda" };
    mockInvoke.mockImplementation(async (command) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "content_list") return { items: [], mediaLinkCategories: [], categories: [], ratingAverage: null } as never;
      return { series: command === "series_delete" ? [second] : [first, second], genres: [] } as never;
    });
    render(<App />);
    await screen.findByRole("heading", { name: "Primera" });
    const tabs = within(screen.getByRole("navigation", { name: "Pestañas abiertas" }));
    const open = (title: string) => fireEvent.click(within(
      screen.getByRole("heading", { name: title }).closest("li")!,
    ).getByRole("button", { name: "Abrir serie" }));
    open("Primera");
    await screen.findByText("Esta serie todavía no tiene contenidos");
    fireEvent.click(tabs.getByRole("button", { name: "Volver a Biblioteca" }));
    open("Primera");
    expect(tabs.getAllByRole("button", { name: "Primera" })).toHaveLength(1);
    await screen.findByText("Esta serie todavía no tiene contenidos");
    fireEvent.click(tabs.getByRole("button", { name: "Volver a Biblioteca" }));
    open("Segunda");
    expect(tabs.getByRole("button", { name: "Segunda" }).getAttribute("aria-current")).toBe("page");
    await screen.findByText("Esta serie todavía no tiene contenidos");
    fireEvent.click(tabs.getByRole("button", { name: "Volver a Biblioteca" }));
    const firstCard = within(screen.getByRole("heading", { name: "Primera" }).closest("li")!);
    fireEvent.click(firstCard.getByLabelText("Acciones de «Primera»"));
    fireEvent.click(await firstCard.findByRole("button", { name: "Eliminar serie" }));
    const confirmation = within(screen.getByRole("dialog"));
    expect(confirmation.getByText(/y todos sus contenidos/)).toBeTruthy();
    fireEvent.click(confirmation.getByRole("button", { name: "Eliminar serie" }));
    await screen.findByRole("button", { name: "Abrir serie" });
    expect(tabs.queryByRole("button", { name: "Primera" })).toBeNull();
    expect(tabs.getByRole("button", { name: "Segunda" })).toBeTruthy();
  });

  it("validates content, saves multiline fields and reorders by keyboard controls", async () => {
    const series = { id: 1, title: "Órbita", favorite: false, ...emptySeriesMetadata, coverKey: null, genreIds: [] };
    const first = { id: 11, categoryId: 1, title: "Original", coverKey: null, watch: initialWatch(21),
      description: "", opinion: "", releaseYear: null, mediaLinks: [] };
    const next = { ...first, id: 12, title: "Especial", watch: initialWatch(22),
      description: "Línea uno\nLínea dos", opinion: "Primera opinión\nSegunda opinión", releaseYear: 2020 };
    const categories = [{ id: 1, name: "Corto" }];
    mockInvoke.mockImplementation(async (command) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "content_list") return { items: [first], mediaLinkCategories: [], categories, ratingAverage: null } as never;
      if (command === "content_save") return { items: [first, next], mediaLinkCategories: [], categories, ratingAverage: null } as never;
      if (command === "content_reorder") return { items: [next, first], mediaLinkCategories: [], categories, ratingAverage: null } as never;
      return { series: [series], genres: [] } as never;
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Abrir serie" }));
    fireEvent.click(await screen.findByRole("button", { name: "Añadir contenido" }));
    const dialog = within(screen.getByRole("dialog"));
    const fill = (label: string, value: string) => fireEvent.change(dialog.getByLabelText(label), { target: { value } });
    fill("Título", next.title);
    fireEvent.click(dialog.getByRole("button", { name: "Guardar" }));
    expect(await dialog.findByText(/Selecciona una categoría o escribe/)).toBeTruthy();
    fill("Categoría", "1");
    fill("Año de estreno", "0");
    fireEvent.click(dialog.getByRole("button", { name: "Guardar" }));
    expect(await dialog.findByText(/Escribe un año entero/)).toBeTruthy();
    fill("Año de estreno", "2020");
    fill("Descripción", next.description);
    fill("Opinión personal", next.opinion);
    fireEvent.click(dialog.getByRole("button", { name: "Guardar" }));
    const special = await screen.findByRole("heading", { name: "Especial" });
    expect(mockInvoke).toHaveBeenCalledWith("content_save", { input: {
      id: null, seriesId: 1, title: next.title, category: "Corto", releaseYear: 2020,
      description: next.description, opinion: next.opinion, cover: { action: "keep" },
    } });
    const specialCard = within(special.closest("li")!);
    fireEvent.click(specialCard.getByText("Más acciones"));
    fireEvent.click(specialCard.getByRole("button", { name: "Subir" }));
    await screen.findByText("Orden guardado.");
    expect(screen.getAllByRole("heading", { level: 3 }).map((item) => item.textContent)).toEqual(["Especial", "Original"]);
    expect(mockInvoke).toHaveBeenCalledWith("content_reorder", { seriesId: 1, id: 12, targetId: 11, placement: "before" });
  });

  it("edits episode totals and decimal ratings, then reflects the average in the catalog", async () => {
    const series = { id: 1, title: "Órbita", favorite: false, ...emptySeriesMetadata, coverKey: null, genreIds: [], ratingAverage: null };
    const item = { id: 11, categoryId: 1, title: "Corto", coverKey: null,
      description: "", opinion: "", releaseYear: null, mediaLinks: [], watch: initialWatch(21) };
    const contents = { items: [item], mediaLinkCategories: [], categories: [{ id: 1, name: "Corto" }], ratingAverage: null };
    mockInvoke.mockImplementation(async (command) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "content_list") return contents as never;
      if (command === "watch_update") return {
        ...contents, ratingAverage: 8.5,
        items: [{ ...item, watch: { ...item.watch, totalEpisodes: 3, ratingTenths: 85,
          session: { ...item.watch.session, status: "watching", watchedEpisodes: 1 } } }],
      } as never;
      return { series: [series], genres: [] } as never;
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Abrir serie" }));
    fireEvent.click(await screen.findByRole("button", { name: "Editar seguimiento" }));
    const modal = within(screen.getByRole("dialog"));
    const fill = (label: string, value: string) => fireEvent.change(modal.getByLabelText(label), { target: { value } });
    fill("Episodios vistos", "4");
    fill("Total de episodios", "3");
    fireEvent.click(modal.getByRole("button", { name: "Guardar" }));
    expect(await modal.findByRole("alert")).toBeTruthy();
    expect(mockInvoke).not.toHaveBeenCalledWith("watch_update", expect.anything());
    fill("Episodios vistos", "1");
    fill("Calificación", "8,5");
    fireEvent.click(modal.getByRole("button", { name: "Guardar" }));
    expect((await screen.findByRole("progressbar")).getAttribute("value")).toBe("1");
    expect(mockInvoke).toHaveBeenCalledWith("watch_update", { input: {
      seriesId: 1, contentId: 11, sessionId: 21, action: {
        kind: "edit", progress: { watchedEpisodes: 1, totalEpisodes: 3 }, ratingTenths: 85,
        startedOn: null, finishedOn: null,
      },
    } });
    fireEvent.click(screen.getByRole("button", { name: "Volver a Biblioteca" }));
    expect(screen.getByText("Promedio 8,5/10")).toBeTruthy();
  });

  it("presents partial stars, a collapsible series description and independent image fallback", async () => {
    const description = "Primera línea\nSegunda línea\nTercera línea\nCuarta línea";
    const series = {
      ...emptySeriesMetadata, id: 1, title: "Horizonte", description, coverKey: "poster", panoramaKey: "wide",
      genreIds: [1], favorite: false, ratingAverage: 9,
      contents: [{ title: "Corto", status: "finished" }],
    };
    mockInvoke.mockImplementation(async (command) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "content_list") return { items: [], mediaLinkCategories: [], categories: [], ratingAverage: 9 } as never;
      return { series: [series], genres: [{ id: 1, name: "Drama" }] } as never;
    });
    const { container } = render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Abrir serie" }));
    const backdrop = () => container.querySelector(".series-hero__art img");
    expect(backdrop()?.getAttribute("src")).toBe("/thumbnail/wide?variant=panorama");
    expect(container.querySelector(".series-hero__layout > .cover img")?.getAttribute("src")).toBe("/thumbnail/poster?variant=detail");
    fireEvent.error(backdrop()!);
    expect(backdrop()?.getAttribute("src")).toBe("/thumbnail/poster?variant=detail");
    expect(screen.getByText("Promedio 9/10")).toBeTruthy();
    const fills = [...container.querySelectorAll<HTMLElement>(".star-rating__star > span")].map((star) => star.style.width);
    expect(fills).toEqual(["100%", "100%", "100%", "100%", "50%"]);
    expect(screen.queryByText("★ 9/10")).toBeNull();
    expect(within(screen.getByRole("list", { name: "Contenidos por estado" })).getByText(/Finalizado/).textContent).toBe("1 Finalizado");
    const expand = screen.getByRole("button", { name: "Leer más" });
    expect(screen.queryByText(/Cuarta línea/)).toBeNull();
    fireEvent.click(expand);
    expect(screen.getByText(/Cuarta línea/).textContent).toBe(description);
    expect(screen.getByRole("button", { name: "Leer menos" }).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Editar serie" }));
    const editor = within(screen.getByRole("dialog"));
    expect((editor.getByLabelText("Descripción general") as HTMLTextAreaElement).value).toBe(description);
    const preview = editor.getByRole("group", { name: "Vista previa de la cabecera de serie" });
    expect(preview.querySelector(".series-hero__art img")?.getAttribute("src")).toBe("/thumbnail/wide?variant=panorama");
    expect(within(preview).queryByRole("button")).toBeNull();
    fireEvent.change(editor.getByRole("textbox", { name: "Título" }), { target: { value: "Horizonte renovado" } });
    expect(within(preview).getByText("Horizonte renovado")).toBeTruthy();
    fireEvent.click(editor.getByRole("button", { name: "Quitar imagen panorámica" }));
    expect(preview.querySelector(".series-hero__art img")?.getAttribute("src")).toBe("/thumbnail/poster?variant=detail");
    fireEvent.click(editor.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByRole("heading", { name: "Horizonte" })).toBeTruthy();
    expect(mockInvoke.mock.calls.some(([command]) => command === "series_save")).toBe(false);
  });

  it("preserves banner framing and opens a single series tab from the banner title", async () => {
    const series = { ...emptySeriesMetadata, id: 1, title: "Órbita", coverKey: "cover", panoramaKey: "panorama",
      genreIds: [], favorite: false, ratingAverage: 8.5,
      banner: { key: "wide", x: 30, y: 60, width: 640, height: 400 },
    };
    mockInvoke.mockImplementation(async (command) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "content_list") return { items: [], categories: [], mediaLinkCategories: [], ratingAverage: 8.5 } as never;
      const current = command === "series_save" ? { ...series, banner: { ...series.banner, x: 90 } } : series;
      return { series: [current], genres: [] } as never;
    });
    const { container } = render(<App />);
    fireEvent.click(await screen.findByLabelText("Acciones de «Órbita»"));
    fireEvent.click(await screen.findByRole("button", { name: "Editar serie" }));
    const dialog = within(screen.getByRole("dialog"));
    const preview = dialog.getByRole("group", { name: "Vista previa del banner" });
    const format = dialog.getByRole<HTMLSelectElement>("combobox", { name: "Encuadre de referencia" });
    expect(format.value).toBe("current");
    expect(Array.from(format.options, (option) => option.value)).toEqual(["current", "compact", "standard", "wide"]);
    fireEvent.change(format, { target: { value: "wide" } });
    expect(format.value).toBe("wide");
    expect(within(preview).queryByRole("button")).toBeNull();
    expect(preview.querySelector("img")?.style.objectPosition).toBe("30% 60%");
    expect(within(preview).getByText("★ 8,5/10")).toBeTruthy();
    expect(dialog.getByText("640 × 400 píxeles")).toBeTruthy();
    expect(dialog.getByText(/La resolución está por debajo/)).toBeTruthy();
    fireEvent.change(dialog.getByRole("slider", { name: "Posición horizontal" }), { target: { value: "90" } });
    expect(preview.querySelector("img")?.style.objectPosition).toBe("90% 60%");
    fireEvent.click(dialog.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockInvoke).toHaveBeenCalledWith("series_save", { input: expect.objectContaining({
      banner: { x: 90, y: 60, image: { action: "keep" } }, cover: { action: "keep" }, panorama: { action: "keep" },
    }) });
    await act(async () => { fireEvent.load(container.querySelector(".home-banner img")!); });
    const banner = () => within(screen.getByRole("region", { name: "Series destacadas" }));
    expect(container.querySelector<HTMLImageElement>(".home-banner img")?.style.objectPosition).toBe("90% 60%");
    expect(banner().getByRole("button", { name: "Abrir serie · Órbita" })).toBeTruthy();
    expect(screen.getByRole("searchbox").closest("section")?.previousElementSibling).toBe(screen.getByRole("region", { name: "Series destacadas" }));
    fireEvent.click(banner().getByRole("button", { name: "Abrir serie · Órbita" }));
    await screen.findByRole("heading", { name: "Órbita", level: 1 });
    const tabs = within(screen.getByRole("navigation", { name: "Pestañas abiertas" }));
    fireEvent.click(tabs.getByRole("button", { name: "Volver a Biblioteca" }));
    fireEvent.click(banner().getByRole("button", { name: "Órbita" }));
    await screen.findByRole("heading", { name: "Órbita", level: 1 });
    expect(tabs.getAllByRole("button", { name: "Órbita" })).toHaveLength(1);
  });

  it("shows no control, a direct category button or a disclosure according to the link count", async () => {
    const series = { ...emptySeriesMetadata, id: 1, title: "Horizonte", coverKey: null, genreIds: [], favorite: false };
    const link: MediaLink = { id: 31, categoryId: 1, categoryName: "OP", name: "Apertura", url: "https://example.com/op", favorite: false };
    const trailer: MediaLink = { id: 32, categoryId: 2, categoryName: "Tráiler", name: "Avance", url: "https://vimeo.com/123", favorite: false };
    const entry: Content = {
      id: 11, categoryId: 1, title: "Prólogo", coverKey: null, description: "", opinion: "", releaseYear: null,
      watch: initialWatch(21), mediaLinks: [],
    };
    const contents: SeriesContents = {
      items: [
        entry,
        { ...entry, id: 12, title: "Piloto", mediaLinks: [link] },
        { ...entry, id: 13, title: "Final", mediaLinks: [link, trailer], watch: { ...entry.watch, ratingTenths: 85 } },
      ],
      categories: [{ id: 1, name: "Temporada" }], mediaLinkCategories: [], updatedAt: "", ratingAverage: 8.5,
    };
    mockInvoke.mockImplementation(async (command, args) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "content_list") return contents as never;
      if (command === "media_link_open") {
        if ((args as { id: number }).id === 32) throw { code: "media_link_open_failed" };
        return "history_unavailable" as never;
      }
      return { series: [series], genres: [] } as never;
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Abrir serie" }));
    await screen.findByRole("heading", { name: entry.title });
    const card = (name: string) => within(screen.getByRole("heading", { name, level: 3 }).closest("li")!);
    expect(card(entry.title).queryByRole("button", { name: /navegador/ })).toBeNull();
    expect(card(entry.title).queryByText(/Enlaces \(/)).toBeNull();
    expect(card(entry.title).getByText("Sin calificar")).toBeTruthy();
    fireEvent.click(card("Piloto").getByRole("button", { name: "OP · Abrir Apertura en el navegador" }));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("media_link_open", { id: 31 }));
    expect(await card("Piloto").findByRole("status")).toHaveProperty("textContent", "El sistema aceptó abrir el enlace, pero no se pudo guardar en Recientes.");
    const multiple = card("Final");
    expect(multiple.getByText("★ 8,5/10")).toBeTruthy();
    const summary = multiple.getByRole("button", { name: "Enlaces (2)" });
    const top = summary.closest(".content-card__top")!;
    const panel = document.getElementById(summary.getAttribute("aria-controls")!)!;
    expect(panel.previousElementSibling).toBe(top);
    expect(panel.hidden).toBe(true);
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(summary);
    expect(panel.hidden).toBe(false);
    expect(summary.getAttribute("aria-expanded")).toBe("true");
    expect(within(panel).getAllByRole("listitem")).toHaveLength(2);
    expect(within(panel).getByText("Avance")).toBeTruthy();
    expect(within(panel).getByText("Tráiler")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Abrir Avance en el navegador" }));
    expect((await within(panel).findByRole("alert")).textContent).toContain("No se pudo abrir el enlace");
    expect(mockInvoke).toHaveBeenCalledWith("media_link_open", { id: 32 });
    fireEvent.keyDown(within(panel).getByRole("button", { name: "Abrir Avance en el navegador" }), { key: "Escape" });
    expect(panel.hidden).toBe(true);
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(summary);
    expect(multiple.getByRole("button", { name: "Editar seguimiento" })).toBeTruthy();
  });

  it("creates a category within the link form and confirms link and category deletions", async () => {
    const series = { ...emptySeriesMetadata, id: 1, title: "Órbita", coverKey: null, genreIds: [], favorite: false };
    const main = { id: 4, name: "OP", usage: 1 };
    const alternative = { id: 5, name: "Otros", usage: 0 };
    const entry: Content = {
      id: 11, categoryId: 1, title: "Piloto", coverKey: null, description: "", opinion: "", releaseYear: null,
      watch: initialWatch(21), mediaLinks: [],
    };
    const contents: SeriesContents = {
      items: [entry], categories: [{ id: 1, name: "Temporada" }], mediaLinkCategories: [],
      updatedAt: "", ratingAverage: null,
    };
    mockInvoke.mockImplementation(async (command, args) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "content_list") return contents as never;
      if (command === "media_link_change") {
        const { change } = args as { change: { kind: string } };
        if (change.kind === "delete") return contents as never;
        return { ...contents,
          items: [{ ...entry, mediaLinks: [{ id: 20, categoryId: 4, categoryName: "OP", name: "Tema", url: "https://example.com/op", favorite: false }] }],
          mediaLinkCategories: [main, alternative],
        } as never;
      }
      if (command === "catalog_taxonomy") {
        const { change } = args as { change: object | null };
        return { genres: [], categories: [], mediaLinkCategories: change ? [{ ...alternative, usage: 1 }] : [main, alternative],
          catalog: null } as never;
      }
      return { series: [series], genres: [] } as never;
    });
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: "Abrir serie" }));
      fireEvent.click(await screen.findByRole("button", { name: "Ver detalle de Piloto" }));
      const panel = within(screen.getByRole("region", { name: "Enlaces multimedia" }));
      fireEvent.click(panel.getByRole("button", { name: "Añadir enlace" }));
      const form = within(screen.getByRole("dialog", { name: "Añadir enlace" }));
      expect(form.getByRole<HTMLSelectElement>("combobox", { name: "Categoría de enlace" }).value).toBe("new");
      for (const [label, value] of [["Nombre del enlace", "Tema"], ["URL HTTPS", "https://example.com/op"],
        ["Nombre de la categoría de enlace", "OP"]]) {
        fireEvent.change(form.getByLabelText(label), { target: { value } });
      }
      fireEvent.click(form.getByRole("button", { name: "Guardar" }));
      expect(await panel.findByText("Tema")).toBeTruthy();
      expect(mockInvoke).toHaveBeenCalledWith("media_link_change", { seriesId: 1, contentId: 11,
        change: { kind: "save", id: null, name: "Tema", url: "https://example.com/op", favorite: false, allowDuplicate: false,
          category: { kind: "new", name: "OP" } },
      });
      const menu = panel.getByLabelText("Acciones de «Tema»");
      expect(menu.closest("details")?.open).toBe(false);
      fireEvent.click(menu);
      expect(menu.closest("details")?.open).toBe(true);
      fireEvent.keyDown(menu, { key: "Escape" });
      expect(menu.closest("details")?.open).toBe(false);
      expect(document.activeElement).toBe(menu);
      fireEvent.click(menu);
      fireEvent.click(panel.getByRole("button", { name: "Eliminar enlace Tema" }));
      fireEvent.click(within(screen.getByRole("dialog", { name: "Eliminar enlace" })).getByRole("button", { name: "Cancelar" }));
      const remove = { seriesId: 1, contentId: 11, change: { kind: "delete", id: 20 } };
      expect(mockInvoke).not.toHaveBeenCalledWith("media_link_change", remove);
      expect(panel.getByText("Tema")).toBeTruthy();
      fireEvent.click(panel.getByRole("button", { name: "Eliminar enlace Tema" }));
      fireEvent.click(within(screen.getByRole("dialog", { name: "Eliminar enlace" })).getByRole("button", { name: "Eliminar" }));
      await panel.findByText("Este contenido aún no tiene enlaces.");
      expect(mockInvoke).toHaveBeenCalledWith("media_link_change", remove);

      fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
      fireEvent.click(screen.getByRole("button", { name: "Géneros y categorías" }));
      const terms = within(await screen.findByRole("region", { name: "Categorías de enlaces" }));
      expect(terms.getByText("1 enlace")).toBeTruthy();
      fireEvent.click(screen.getByText("Eliminar géneros y categorías"));
      fireEvent.click(await screen.findByRole("button", { name: "Eliminar OP" }));
      const confirm = within(screen.getByRole("dialog", { name: "Eliminar categoría de enlace" }));
      const reassign = confirm.getByRole<HTMLButtonElement>("button", { name: "Reasignar y eliminar" });
      expect(reassign.disabled).toBe(true);
      fireEvent.change(confirm.getByRole("combobox"), { target: { value: "5" } });
      fireEvent.click(reassign);
      await waitFor(() => expect(terms.queryByText("OP")).toBeNull());
      expect(mockInvoke).toHaveBeenCalledWith("catalog_taxonomy", {
        change: { kind: "delete", group: "media_link_category", id: 4, replacementId: 5 },
      });
    } finally {
      scroll.mockRestore();
    }
  });

  it("opens the content detail inside its series tab and restores the filter, focus and scroll", async () => {
    const series = { ...emptySeriesMetadata, id: 1, title: "Horizonte", coverKey: null, genreIds: [], favorite: false, ratingAverage: null };
    const watch = initialWatch(21);
    const item = {
      id: 11, categoryId: 1, title: "Prólogo", coverKey: null, description: "Introducción\nCompleta",
      opinion: "Una buena apertura", releaseYear: 2024, mediaLinks: [], watch: { ...watch, ratingTenths: 85, totalEpisodes: 3,
        session: { ...watch.session, watchedEpisodes: 1, status: "watching", startedOn: "2026-10-20" } },
    };
    const categories = [{ id: 1, name: "Especial" }, { id: 2, name: "Corto" }];
    const preferences = { ...defaultPreferences, contentFilters: { 1: { categoryId: 1, status: "watching" } } };
    mockInvoke.mockImplementation(async (command) => {
      if (command === "catalog_preferences") return preferences as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "content_list") return { items: [item], mediaLinkCategories: [], categories, ratingAverage: 8.5 } as never;
      return { series: [series], genres: [] } as never;
    });
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const position = vi.spyOn(window, "scrollY", "get").mockReturnValue(420);
    try {
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: "Abrir serie" }));
      const open = await screen.findByRole("button", { name: "Ver detalle de Prólogo" });
      fireEvent.click(open);
      expect(screen.getByRole("heading", { level: 1, name: "Prólogo" })).toBe(document.activeElement);
      expect(screen.getAllByRole("button", { name: "Horizonte" })).toHaveLength(1);
      expect(screen.getByText("Especial · 2024", { selector: ".content-detail p" })).toBeTruthy();
      expect(screen.getByText(/Introducción Completa/).textContent).toBe(item.description);
      expect(screen.getByText(item.opinion)).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Historial de visualización" })).toBeNull();
      expect(screen.getAllByText(new Intl.DateTimeFormat("es", {
        dateStyle: "medium", timeZone: "UTC",
      }).format(new Date("2026-10-20")))).toHaveLength(1);
      expect(scroll).toHaveBeenLastCalledWith(0, 0);
      fireEvent.click(screen.getByRole("button", { name: "Volver a la serie" }));
      expect((screen.getByLabelText("Filtrar por categoría") as HTMLSelectElement).value).toBe("1");
      expect((screen.getByLabelText("Filtrar por estado") as HTMLSelectElement).value).toBe("watching");
      expect(document.activeElement).toBe(open);
      expect(scroll).toHaveBeenLastCalledWith(0, 420);
    } finally {
      scroll.mockRestore();
      position.mockRestore();
    }
  });

  it("confirms a manual reset and preserves the current session", async () => {
    const series = { id: 1, title: "Órbita", favorite: false, ...emptySeriesMetadata, coverKey: null, genreIds: [], ratingAverage: null };
    const watch = initialWatch(21);
    const item = { id: 11, categoryId: 1, title: "Corto", coverKey: null,
      description: "", opinion: "", releaseYear: null, mediaLinks: [], watch: {
        ...watch, totalEpisodes: 2, session: {
          ...watch.session, status: "finished" as const, watchedEpisodes: 2,
        },
      },
    };
    const contents = { items: [item], mediaLinkCategories: [], categories: [], ratingAverage: null };
    mockInvoke.mockImplementation(async (command) => {
      if (command === "catalog_preferences") return defaultPreferences as never;
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "content_list") return contents as never;
      if (command === "watch_update") {
        return { ...contents, items: [{ ...item, watch: { ...item.watch, session: {
          ...watch.session,
        } } }] } as never;
      }
      return { series: [series], genres: [] } as never;
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Abrir serie" }));
    fireEvent.change(await screen.findByLabelText("Estado de visualización"), { target: { value: "to_watch" } });
    let modal = within(screen.getByRole("dialog"));
    fireEvent.click(modal.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByText("2 de 2 episodios vistos")).toBeTruthy();
    expect(mockInvoke).not.toHaveBeenCalledWith("watch_update", expect.anything());
    fireEvent.change(screen.getByLabelText("Estado de visualización"), { target: { value: "to_watch" } });
    modal = within(screen.getByRole("dialog"));
    fireEvent.click(modal.getByRole("button", { name: "Reiniciar" }));
    await screen.findByText("0 de 2 episodios vistos");
    expect(mockInvoke).toHaveBeenCalledWith("watch_update", { input: {
      seriesId: 1, contentId: 11, sessionId: 21, action: { kind: "set_status", status: "to_watch", resetProgress: true },
    } });
    expect(screen.queryByRole("button", { name: "Volver a ver" })).toBeNull();
  });

  it("restores the catalog filters and saves the reset", async () => {
    let saved = { ...defaultPreferences, query: "pelicula", favoriteOnly: true, direction: "desc" as const };
    const matching = { id: 1, title: "Órbita", favorite: true, ...emptySeriesMetadata,
      contents: [{ title: "Película 1", status: "finished" }, { title: "Película 2", status: "watching" }],
      genreIds: [], coverKey: null };
    mockInvoke.mockImplementation(async (command, args) => {
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "catalog_preferences") {
        const value = (args as { value: typeof saved | null }).value;
        if (value) saved = value;
        return saved as never;
      }
      return { series: [matching, { ...matching, id: 2, title: "Estación", favorite: false }], genres: [] } as never;
    });
    const first = render(<App />);
    const search = await screen.findByRole("searchbox", { name: "Buscar series o contenidos" });
    expect((search as HTMLInputElement).value).toBe("pelicula");
    expect(screen.getAllByRole("heading", { name: "Órbita" })).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Estación" })).toBeNull();
    fireEvent.change(search, { target: { value: "inexistente" } });
    expect(screen.getByRole("heading", { name: "Ninguna serie coincide" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restablecer filtros" }));
    await waitFor(() => expect(saved).toEqual(defaultPreferences));
    first.unmount();
    render(<App />);
    expect((await screen.findByRole("searchbox") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("heading", { name: "Estación" })).toBeTruthy();
  });

  it("combines advanced filters, reports the result count, and hides the redundant favorites control", async () => {
    const item = { id: 1, title: "Órbita", ...emptySeriesMetadata, coverKey: null, genreIds: [1], favorite: true,
      contents: [{ title: "Piloto", status: "watching", categoryId: 1, ratingTenths: null }] };
    mockInvoke.mockImplementation(async (command, args) => (
      command === "storage_health" ? { schemaVersion: 10 } :
        command === "catalog_preferences" ? (args as { value: Preferences | null }).value ?? defaultPreferences :
          { series: [item, { ...item, id: 2, title: "Estación", genreIds: [2], favorite: false }],
            genres: [{ id: 1, name: "Drama" }, { id: 2, name: "Misterio" }] }
    ) as never);
    render(<App />);
    await screen.findByText("2 resultados");
    expect(screen.queryByRole("checkbox", { name: "Drama" })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Filtros" });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("checkbox", { name: "Drama" }));
    const status = screen.getByRole("combobox", { name: "Filtrar por estado" });
    fireEvent.change(status, { target: { value: "watching" } });
    await screen.findByText("1 resultado");
    expect(toggle.getAttribute("aria-label")).toContain("2 filtros activos");
    fireEvent.keyDown(status, { key: "Escape" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Favoritos" }));
    fireEvent.click(screen.getByRole("button", { name: /Filtros/ }));
    expect(screen.queryByRole("checkbox", { name: "Solo favoritas" })).toBeNull();
    expect(screen.getByText("1 serie favorita")).toBeTruthy();
  });

  it("retains the sidebar selection within the session after navigating", async () => {
    const { container } = render(<App />);
    await screen.findByRole("searchbox");
    const logo = container.querySelector<HTMLImageElement>(".brand__mark");
    expect(logo?.getAttribute("src")).toMatch(/64x64\.png/);
    expect(logo?.getAttribute("alt")).toBe("");
    const nav = within(screen.getByRole("navigation", { name: "Navegación principal" }));
    fireEvent.click(screen.getByRole("button", { name: "Plegar barra lateral" }));
    expect(screen.getByRole("button", { name: "Expandir barra lateral" }).getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".brand__mark")).toBe(logo);
    fireEvent.click(nav.getByRole("button", { name: "Favoritos" }));
    expect(nav.getByRole("button", { name: "Favoritos" }).getAttribute("aria-current")).toBe("page");
    const toggle = screen.getByRole("button", { name: "Expandir barra lateral" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("moves focus across work tabs and returns focus after a keyboard close", async () => {
    const base = { ...emptySeriesMetadata, favorite: false, genreIds: [], coverKey: null };
    const series = [{ ...base, id: 1, title: "Primera" }, { ...base, id: 2, title: "Segunda" }];
    mockInvoke.mockImplementation(async (command) => (
      command === "storage_health" ? { schemaVersion: 10 } :
        command === "catalog_preferences" ? defaultPreferences :
          command === "content_list" ? { items: [], categories: [], mediaLinkCategories: [], ratingAverage: null } :
            { series, genres: [] }
    ) as never);
    render(<App />);
    const tabs = within(screen.getByRole("navigation", { name: "Pestañas abiertas" }));
    const root = tabs.getByRole("button", { name: "Volver a Biblioteca" });
    fireEvent.click(await screen.findByRole("button", { name: "Primera" }));
    await screen.findByRole("heading", { name: "Primera", level: 1 });
    fireEvent.click(root);
    fireEvent.click(screen.getByRole("button", { name: "Segunda" }));
    await screen.findByRole("heading", { name: "Segunda", level: 1 });
    const first = tabs.getByRole("button", { name: "Primera" });
    const second = tabs.getByRole("button", { name: "Segunda" });
    second.focus();
    fireEvent.keyDown(second, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(first);
    expect(second.getAttribute("aria-current")).toBe("page");
    fireEvent.keyDown(first, { key: "End" });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: "Delete" });
    expect(tabs.queryByRole("button", { name: "Segunda" })).toBeNull();
    expect(document.activeElement).toBe(first);
    expect(first.getAttribute("aria-current")).toBe("page");
  });

  it("uses dark mode for legacy preferences and restores cover size on reopening", async () => {
    let saved: Preferences = { ...defaultPreferences, theme: "light", coverSize: "small", query: "Órbita" };
    mockInvoke.mockImplementation(async (command, args) => {
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "catalog_preferences") {
        const next = (args as { value: Preferences | null }).value;
        if (next) saved = next;
        return saved as never;
      }
      if (command === "catalog_taxonomy") return { genres: [], categories: [], mediaLinkCategories: [], catalog: null } as never;
      return { series: [], genres: [] } as never;
    });
    const first = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    fireEvent.click(screen.getByRole("button", { name: "Apariencia" }));
    expect(screen.queryByRole("radio", { name: "Claro" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Oscuro" })).toBeNull();
    expect(document.documentElement.dataset.theme).toBe("dark");
    await waitFor(() => expect(first.container.querySelector(".app")?.getAttribute("data-cover-size")).toBe("small"));
    fireEvent.change(screen.getByRole("combobox", { name: "Tamaño de portada" }), { target: { value: "large" } });
    await waitFor(() => expect(saved).toMatchObject({ theme: "dark", coverSize: "large", query: "Órbita" }));
    first.unmount();
    const reopened = render(<App />);
    await screen.findByRole("searchbox");
    expect(reopened.container.querySelector(".app")?.getAttribute("data-cover-size")).toBe("large");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("confirms unlinking a genre and requires a destination before deleting a used category", async () => {
    const genres = [{ id: 1, name: "Drama", usage: 1 }];
    const categories = [{ id: 1, name: "Corto", usage: 2 }, { id: 2, name: "Película", usage: 0 }];
    let saved: Preferences = { ...defaultPreferences, genreIds: [1],
      contentFilters: { "9": { categoryId: 1, status: "finished" } } };
    const catalog = { series: [], genres: [] };
    mockInvoke.mockImplementation(async (command, args) => {
      if (command === "storage_health") return { schemaVersion: 10 } as never;
      if (command === "catalog_preferences") {
        const next = (args as { value: Preferences | null }).value;
        if (next) saved = next;
        return saved as never;
      }
      if (command === "catalog_taxonomy") {
        const change = (args as { change: { kind: string; group: string } | null }).change;
        if (change?.group === "genre") return { genres: [], categories, mediaLinkCategories: [], catalog } as never;
        if (change?.group === "category") return {
          genres: [], categories: [{ ...categories[1], usage: 2 }], mediaLinkCategories: [], catalog,
        } as never;
        return { genres, categories, mediaLinkCategories: [], catalog: null } as never;
      }
      return catalog as never;
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Configuración" }));
    expect(screen.queryByRole("region", { name: "Diagnóstico y mantenimiento" })).toBeNull();
    expect(mockInvoke.mock.calls.filter(([command]) => command === "catalog_taxonomy")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Géneros y categorías" }));
    expect(await screen.findByText("1 serie")).toBeTruthy();
    expect(screen.getByText("2 contenidos")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    fireEvent.click(screen.getByRole("button", { name: "Géneros y categorías" }));
    expect(mockInvoke.mock.calls.filter(([command]) => command === "catalog_taxonomy")).toHaveLength(1);
    const names = within(screen.getByRole("region", { name: "Géneros" }));
    fireEvent.click(screen.getByText("Eliminar géneros y categorías"));
    fireEvent.click(await screen.findByRole("button", { name: "Eliminar Drama" }));
    let modal = within(screen.getByRole("dialog"));
    expect(modal.getByText(/Se desvinculará de 1 serie/)).toBeTruthy();
    fireEvent.click(modal.getByRole("button", { name: "Cancelar" }));
    expect(names.getByText("Drama")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Eliminar Drama" }));
    modal = within(screen.getByRole("dialog"));
    fireEvent.click(modal.getByRole("button", { name: "Eliminar" }));
    await waitFor(() => expect(screen.queryByText("Drama")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Eliminar Corto" }));
    modal = within(screen.getByRole("dialog"));
    const submit = modal.getByRole("button", { name: "Reasignar y eliminar" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(modal.getByRole("combobox", { name: "Categoría de destino" }), { target: { value: "2" } });
    fireEvent.click(submit);
    expect(mockInvoke).toHaveBeenCalledWith("catalog_taxonomy", {
      change: { kind: "delete", group: "category", id: 1, replacementId: 2 },
    });
    await waitFor(() => expect(saved).toMatchObject({
      genreIds: [], contentFilters: { "9": { categoryId: null, status: "finished" } },
    }));
  });
});
