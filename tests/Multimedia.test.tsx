import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import App from "../src/App";
import type { LinkCardActions } from "../src/features/links/LinkCards";
import { RecentLinks } from "../src/features/links/RecentLinks";
import { LocaleContext, locales } from "../src/locales/locale";
import type { Series } from "../src/services/catalog";
import type { LinkedEntry, LinkRecency, MediaLinkChange } from "../src/services/mediaLinks";
import { defaultPreferences, type Preferences } from "../src/services/preferences";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(), isTauri: () => false, convertFileSrc: (key: string) => "/thumbnail/" + key,
}));

const ipc = vi.mocked(invoke);
const categories = ["Apertura", "Vídeo", "Tráiler", "Otros"].map((name, i) => ({ id: i + 1, name, usage: 125 }));
const contentCategories = ["Temporada", "Película", "Especial"];
Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
  close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
});

function fixture() {
  const series: Series[] = Array.from({ length: 124 }, (_, i) => ({
    id: i + 1, title: i < 2 ? "Órbita" : `Serie ${String(i + 1).padStart(3, "0")}`,
    coverKey: i % 2 === 0 ? "series-" + (i + 1) : null, description: "", panoramaKey: null,
    banner: i <= 1 ? { key: "banner-" + (i + 1), x: 50, y: 50, width: 960, height: 360 } : null,
    favorite: i === 122, genreIds: [], ratingAverage: null, createdAt: "", updatedAt: "",
    contents: contentCategories.map((_, j) => ({
      title: j === 1 ? "Película de Órbita" : "Contenido gemelo", status: "to_watch", categoryId: j + 1, ratingTenths: null,
    })),
  }));
  const links: LinkedEntry[] = Array.from({ length: 500 }, (_, i) => {
    const parent = series[i % 120];
    const slot = Math.floor(i / 120) % 3;
    const category = categories[i % categories.length];
    return {
      id: i + 1, name: "Enlace " + (i + 1), url: "https://example.com/" + (i % 499), favorite: i % 24 === 0,
      categoryId: category.id, categoryName: category.name, seriesId: parent.id, seriesTitle: parent.title,
      seriesCoverKey: parent.coverKey, contentId: (parent.id - 1) * 3 + slot + 1, contentTitle: parent.contents[slot].title,
      contentCoverKey: slot === 0 ? "content-" + parent.id : null, contentCategoryName: contentCategories[slot],
      linkOrder: 7 - Math.floor(i / 120), contentOrder: slot === 1 ? 0 : 7,
      globalOrder: i, createdAt: null, updatedAt: null,
    };
  });
  return { series, links };
}

function mockLibrary(value = defaultPreferences, large = true, initialHistory: LinkRecency[] = []) {
  const data = fixture();
  let links = large ? data.links : data.links.slice(0, 8);
  let recency = [...initialHistory];
  let saved = structuredClone(value);
  ipc.mockReset();
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "media_link_library": return structuredClone({ links, categories, recency }) as never;
      case "media_link_open": {
        const { id } = args as { id: number };
        recency = [{ id, openedAt: Date.now() }, ...recency.filter((row) => row.id !== id)];
        return "recorded" as never;
      }
      case "media_link_recency": {
        const { change } = args as { change: null | { kind: "forget"; id: number } | { kind: "clear" } };
        if (!change) return structuredClone(recency) as never;
        recency = change.kind === "clear" ? [] : recency.filter((row) => row.id !== change.id);
        return null as never;
      }
      case "catalog_list": return { series: large ? data.series : data.series.slice(0, 8), genres: [] } as never;
      case "catalog_preferences": {
        const next = (args as { value: Preferences | null }).value;
        if (next) saved = structuredClone(next);
        return structuredClone(saved) as never;
      }
      case "media_link_change": {
        const { change } = args as { change: MediaLinkChange };
        if (change.kind === "favorite") {
          links = links.map((link) => link.id === change.id ? { ...link, favorite: change.favorite } : link);
        }
        if (change.kind === "save") {
          if (links.find((link) => link.id === change.id)?.url !== change.url) {
            recency = recency.filter((row) => row.id !== change.id);
          }
          links = links.map((link) => link.id === change.id ? { ...link, name: change.name, url: change.url } : link);
        }
        if (change.kind === "delete") {
          links = links.filter((link) => link.id !== change.id);
          recency = recency.filter((row) => row.id !== change.id);
        }
        return { items: [], updatedAt: "", ratingAverage: null, categories: [], mediaLinkCategories: categories } as never;
      }
      case "media_link_reorder": {
        const { id, targetId, placement } = args as { id: number; targetId: number; placement: "before" | "after" };
        const moved = links.find((link) => link.id === id)!;
        links = links.filter((link) => link.id !== id);
        links.splice(links.findIndex((link) => link.id === targetId) + Number(placement === "after"), 0, moved);
        links = links.map((link, globalOrder) => ({ ...link, globalOrder }));
        return undefined as never;
      }
      case "library_statistics": return {
        seriesCount: 124, contentCount: 372, favorites: 1, totalEpisodes: 0, average: null,
        statuses: [], genres: [], categories: [], ratings: [], ranking: [],
      } as never;
      case "storage_health": return { schemaVersion: 10 } as never;
      case "backup_access": return { kind: "status", status: { automatic: false, lastSuccess: null } } as never;
      default: return undefined as never;
    }
  });
  return { data, saved: () => saved, links: () => links,
    history: () => recency,
    reads: () => ipc.mock.calls.filter(([command]) => command === "media_link_library").length };
}

const nav = () => within(screen.getByRole("navigation", { name: /Navegación principal|Main navigation/ }));
const panel = () => within(screen.getByRole("tabpanel"));
const selectTab = (label: string) => fireEvent.click(screen.getByRole("tab", { name: label }));
const pickCategory = (name: string) => {
  fireEvent.click(panel().getByText(/^Categorías de enlaces/));
  fireEvent.click(panel().getByRole("checkbox", { name }));
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shares one 500-link load across tabs, groups by ID and restores the series grid", async () => {
  const mock = mockLibrary();
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const scrollY = vi.spyOn(window, "scrollY", "get").mockReturnValue(815);
  const { container } = render(<App />);
  fireEvent.click(nav().getByRole("button", { name: "Enlaces" }));
  expect(screen.getAllByRole("tab").map((button) => button.textContent)).toEqual(["Favoritos", "Recientes", "Por serie", "Todos"]);
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Favoritos");
  await panel().findByRole("button", { name: "Enlace 1" });
  expect(container.querySelectorAll(".link-card")).toHaveLength(21);
  expect(container.querySelectorAll('[draggable="true"]')).toHaveLength(0);
  const sharedCard = container.querySelector(".link-card");
  selectTab("Todos");
  expect(container.querySelector(".link-card") === sharedCard).toBe(true);
  selectTab("Favoritos");
  const favoriteTab = screen.getByRole("tab", { name: "Favoritos" });
  fireEvent.keyDown(favoriteTab, { key: "ArrowRight" });
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Recientes", selected: true }));
  expect(panel().getByRole("heading", { name: "Todavía no hay aperturas recientes" })).toBeTruthy();
  expect(panel().queryByRole("button", { name: /historial/i })).toBeNull();
  expect(container.querySelector(".link-card")).toBeNull();

  selectTab("Por serie");
  expect(container.querySelectorAll(".link-series-card")).toHaveLength(120);
  expect(panel().queryByText("Serie 124")).toBeNull();
  const sort = panel().getByRole<HTMLSelectElement>("combobox", { name: "Ordenar series por" });
  expect(sort.value).toBe("title_asc");
  const other = container.querySelector<HTMLButtonElement>('[data-series-id="2"]')!;
  expect(other.querySelector("img")).toBeNull();
  fireEvent.click(other);
  expect(container.querySelector(".link-series-heading img")?.getAttribute("src")).toContain("banner-2");
  expect(container.querySelector(".link-card__title")?.textContent).toBe("Enlace 482");
  fireEvent.click(panel().getByRole("button", { name: "Volver a las series" }));
  const restoredSort = panel().getByRole("combobox", { name: "Ordenar series por" });
  fireEvent.change(restoredSort, { target: { value: "count_asc" } });
  expect(container.querySelector(".link-series-card")?.textContent).toContain("4 enlaces");
  fireEvent.change(restoredSort, { target: { value: "title_desc" } });
  expect(container.querySelector(".link-series-card")?.textContent).toContain("Serie 120");
  fireEvent.change(restoredSort, { target: { value: "count_desc" } });
  expect(container.querySelector(".link-series-card")?.textContent).toContain("5 enlaces");
  pickCategory("Apertura");
  fireEvent.change(panel().getByRole("searchbox"), { target: { value: "Pelicula de orbita" } });
  const first = container.querySelector<HTMLButtonElement>('[data-series-id="1"]')!;
  expect(first.textContent).toContain("5 enlaces");
  expect(first.querySelector("img")?.getAttribute("src")).toContain("series-1");
  const grid = container.querySelector(".link-series-grid")!;
  expect(grid.querySelector('[data-series-id="2"]')).toBeNull();
  fireEvent.change(panel().getByRole("searchbox"), { target: { value: "Orbita" } });
  expect(first.isConnected).toBe(true);
  fireEvent.click(first);
  const banner = container.querySelector<HTMLImageElement>(".link-series-heading img")!;
  expect(banner.getAttribute("src")).toContain("banner-1");
  fireEvent.error(banner);
  expect(container.querySelector(".link-series-heading img")?.getAttribute("src")).toContain("series-1");
  expect(scroll).toHaveBeenLastCalledWith(0, 0);
  expect(document.activeElement).toBe(panel().getByRole("heading", { name: "Órbita" }));
  expect(panel().getByRole("button", { name: "Abrir ficha de la serie" })).toBeTruthy();
  expect(container.querySelector(".link-series-grid")).toBeNull();
  expect(container.querySelectorAll(".link-series-content")).toHaveLength(3);
  const parts = [...container.querySelectorAll(".link-series-content")];
  expect(parts.map((part) => part.querySelector("p")?.textContent)).toEqual(["Película", "Temporada", "Especial"]);
  expect(parts.map((part) => [...part.querySelectorAll(".link-card__title")].map((title) => title.textContent)))
    .toEqual([["Enlace 481", "Enlace 121"], ["Enlace 361", "Enlace 1"], ["Enlace 241"]]);
  expect(container.querySelectorAll('[draggable="true"]')).toHaveLength(0);
  fireEvent.click(panel().getByRole("button", { name: "Volver a las series" }));
  const restored = container.querySelector('[data-series-id="1"]');
  expect(document.activeElement).toBe(restored);
  expect(scroll).toHaveBeenLastCalledWith(0, 815);
  expect(panel().getByRole<HTMLInputElement>("searchbox").value).toBe("Orbita");
  expect(panel().getByRole<HTMLSelectElement>("combobox").value).toBe("count_desc");
  expect(panel().getByText("Categorías de enlaces (1)")).toBeTruthy();
  scrollY.mockReturnValue(0);

  selectTab("Todos");
  expect(container.querySelectorAll(".link-card")).toHaveLength(500);
  expect(container.querySelectorAll(".links-grid img").length).toBeGreaterThan(0);
  expect([...container.querySelectorAll(".links-grid img")].every((image) => image.getAttribute("loading") === "lazy")).toBe(true);
  expect(panel().getByRole<HTMLInputElement>("searchbox").value).toBe("");
  fireEvent.change(panel().getByRole("searchbox"), { target: { value: "Enlace 500" } });
  expect(container.querySelectorAll(".link-card")).toHaveLength(1);
  expect(container.querySelector('[draggable="true"]')).toBeNull();
  selectTab("Favoritos");
  const heart = panel().getByRole("button", { name: "Quitar «Enlace 1» de favoritos" });
  expect(mock.reads()).toBe(1);
  expect(ipc.mock.calls.some(([command]) => command === "content_list")).toBe(false);
  scroll.mockClear();
  heart.focus();
  fireEvent.click(heart);
  await waitFor(() => expect(container.querySelectorAll(".link-card")).toHaveLength(20));
  expect(document.activeElement).toBe(container.querySelector(".link-card .media-link-heart"));
  expect(scroll).not.toHaveBeenCalled();
  selectTab("Todos");
  expect(panel().getByRole<HTMLInputElement>("searchbox").value).toBe("Enlace 500");
  fireEvent.change(panel().getByRole("searchbox"), { target: { value: "Enlace 1" } });
  const entry = container.querySelector<HTMLLIElement>(".link-card")!;
  expect(within(entry).getByRole("button", { name: "Marcar «Enlace 1» como favorito" })).toBeTruthy();
  expect(ipc.mock.calls.some(([command]) => command === "media_link_reorder")).toBe(false);
  expect(mock.reads()).toBe(2);
  expect(mock.data.series.flatMap((series) => series.contents)).toHaveLength(372);
  expect(mock.data.links[0].url).toBe(mock.data.links[499].url);
  fireEvent.click(nav().getByRole("button", { name: "Biblioteca" }));
  expect(await screen.findByRole("heading", { name: "Serie 124" })).toBeTruthy();
  fireEvent.click(nav().getByRole("button", { name: "Estadísticas" }));
  await waitFor(() => expect(container.querySelector(".insight-metrics")?.textContent).toContain("372"));
  expect(document.documentElement.dataset.theme).toBe("dark");
}, 20000);

it("persists separate filters and sort, keeping searches in the session and legacy Todos settings intact", async () => {
  const mock = mockLibrary({ ...defaultPreferences, theme: "light", query: "serie",
    links: { categoryIds: [3], favoriteOnly: false, sortBy: "updated", direction: "desc" } }, false);
  const first = render(<App />);
  fireEvent.click(nav().getByRole("button", { name: "Enlaces" }));
  await panel().findByText("Categorías de enlaces");
  pickCategory("Apertura");
  fireEvent.change(panel().getByRole("combobox", { name: "Ordenar enlaces por" }), { target: { value: "series" } });
  fireEvent.change(panel().getByRole("searchbox"), { target: { value: "favorita" } });
  selectTab("Recientes");
  pickCategory("Vídeo");
  fireEvent.change(panel().getByRole("searchbox"), { target: { value: "reciente" } });
  selectTab("Por serie");
  pickCategory("Otros");
  fireEvent.change(panel().getByRole("combobox"), { target: { value: "title_desc" } });
  fireEvent.change(panel().getByRole("searchbox"), { target: { value: "Explorar" } });
  selectTab("Todos");
  expect(panel().getByText("Categorías de enlaces (1)")).toBeTruthy();
  expect(panel().getByRole<HTMLSelectElement>("combobox", { name: "Ordenar enlaces por" }).value).toBe("updated");
  expect(panel().getByRole<HTMLInputElement>("searchbox").value).toBe("");
  selectTab("Recientes");
  expect(panel().getByRole<HTMLInputElement>("searchbox").value).toBe("reciente");

  await waitFor(() => expect(mock.saved().linkViews).toEqual({
    favorites: { categoryIds: [1], sortBy: "series", direction: "asc" },
    recent: { categoryIds: [2] }, series: { categoryIds: [4], sortBy: "title_desc" },
  }));
  expect(mock.saved().links).toEqual({ categoryIds: [3], favoriteOnly: false, sortBy: "updated", direction: "desc" });
  expect(mock.saved().query).toBe("serie");
  first.unmount();
  render(<App />);
  fireEvent.click(nav().getByRole("button", { name: "Enlaces" }));
  await panel().findByText("Categorías de enlaces (1)");
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Favoritos");
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(panel().getByRole<HTMLInputElement>("searchbox").value).toBe("");
  expect(panel().getByRole<HTMLSelectElement>("combobox", { name: "Ordenar enlaces por" }).value).toBe("series");
  selectTab("Por serie");
  expect(panel().getByRole<HTMLSelectElement>("combobox").value).toBe("title_desc");
  expect(panel().getByRole<HTMLInputElement>("searchbox").value).toBe("");
  selectTab("Recientes");
  expect(panel().getByText("Categorías de enlaces (1)")).toBeTruthy();
  expect(panel().getByRole<HTMLInputElement>("searchbox").value).toBe("");
});

it("shows the favorites empty state and localized tab labels in English", async () => {
  mockLibrary({ ...defaultPreferences, language: "en", links: { ...defaultPreferences.links } }, false);
  const ipcImplementation = ipc.getMockImplementation()!;
  ipc.mockImplementation((command, args) => command === "media_link_library"
    ? Promise.resolve({ links: [], categories } as never) : ipcImplementation(command, args));
  render(<App />);
  fireEvent.click(await nav().findByRole("button", { name: "Links" }));
  expect(await panel().findByRole("heading", { name: "No favorite links yet" })).toBeTruthy();
  expect(screen.getAllByRole("tab").map((item) => item.textContent)).toEqual(["Favorites", "Recent", "By series", "All"]);
  fireEvent.click(panel().getByRole("button", { name: "See all links" }));
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("All");
  expect(panel().getByRole("heading", { name: "No links have been added yet" })).toBeTruthy();
});

it("keeps Todos actions and reorders globally through both keyboard controls and drag", async () => {
  const mock = mockLibrary(defaultPreferences, false);
  const { container } = render(<App />);
  fireEvent.click(nav().getByRole("button", { name: "Enlaces" }));
  selectTab("Todos");
  const card = (name: string) => panel().getByRole("button", { name }).closest("li")!;
  await panel().findByRole("button", { name: "Enlace 1" });
  fireEvent.click(panel().getByRole("button", { name: "Enlace 1" }));
  expect(ipc).toHaveBeenCalledWith("media_link_open", { id: 1 });

  const menu = (name: string) => {
    const details = card(name).querySelector("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    return within(details);
  };
  const order = () => [...container.querySelectorAll(".link-card__title")].map((title) => title.textContent);
  expect(container.querySelectorAll(".link-card__menu-actions")).toHaveLength(0);
  fireEvent.click(menu("Enlace 1").getByRole("button", { name: "Bajar" }));
  expect(ipc).toHaveBeenCalledWith("media_link_reorder", { id: 1, targetId: 2, placement: "after" });
  await waitFor(() => expect(order().slice(0, 2)).toEqual(["Enlace 2", "Enlace 1"]));
  const payload = new Map<string, string>();
  const transfer = { types: ["application/x-mylist-link"],
    setData: (key: string, value: string) => payload.set(key, value), getData: (key: string) => payload.get(key) ?? "" };
  fireEvent.dragStart(card("Enlace 2").querySelector('[draggable="true"]')!, { dataTransfer: transfer });
  fireEvent.drop(card("Enlace 1"), { dataTransfer: transfer });
  expect(ipc).toHaveBeenCalledWith("media_link_reorder", { id: 2, targetId: 1, placement: "after" });
  await waitFor(() => expect(order().slice(0, 2)).toEqual(["Enlace 1", "Enlace 2"]));
  expect(mock.links().map((link) => link.linkOrder)).toEqual(mock.data.links.slice(0, 8).map((link) => link.linkOrder));

  const details = card("Enlace 1").querySelector("details")!;
  const summary = details.querySelector("summary")!;
  const copyButton = menu("Enlace 1").getByRole("button", { name: "Copiar URL" });
  copyButton.focus();
  fireEvent.keyDown(copyButton, { key: "Escape" });
  expect(document.activeElement).toBe(summary);
  await waitFor(() => expect(details.querySelector(".link-card__menu-actions")).toBeNull());

  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  try {
    fireEvent.click(menu("Enlace 1").getByRole("button", { name: "Copiar URL" }));
    await panel().findByText("URL copiada.");
    expect(writeText).toHaveBeenCalledWith("https://example.com/0");
  } finally {
    vi.unstubAllGlobals();
  }

  fireEvent.click(menu("Enlace 1").getByRole("button", { name: "Editar" }));
  const editor = within(screen.getByRole("dialog", { name: "Editar enlace" }));
  fireEvent.change(editor.getByRole("textbox", { name: "Nombre del enlace" }), { target: { value: "Enlace renombrado" } });
  await act(async () => { fireEvent.click(editor.getByRole("button", { name: "Guardar" })); });
  expect(panel().getByRole("button", { name: "Enlace renombrado" })).toBeTruthy();
  selectTab("Favoritos");
  expect(panel().getByRole("button", { name: "Enlace renombrado" })).toBeTruthy();
  fireEvent.click(menu("Enlace renombrado").getByRole("button", { name: "Eliminar" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Eliminar" }));
  await panel().findByRole("heading", { name: "Todavía no hay enlaces favoritos" });
  selectTab("Todos");
  expect(panel().queryByRole("button", { name: "Enlace renombrado" })).toBeNull();
  expect(container.querySelectorAll(".link-card")).toHaveLength(7);
});

it("uses only the latest 20 distinct synthetic openings with relative dates and shared link cards", () => {
  const samples = fixture().links.slice(0, 24);
  const now = new Date(2026, 11, 3, 15).getTime();
  const yesterday = new Date(2026, 11, 2, 16).getTime();
  const history = samples.map((link, i) => ({
    link, openedAt: i === 0 ? now - 300000 : i === 1 ? yesterday : now - (i + 1) * 86400000,
  })).reverse();
  history.push({ link: samples[0], openedAt: now - 30 * 86400000 });
  const actions: LinkCardActions = {
    open: vi.fn(), navigate: vi.fn(), favorite: vi.fn(), copy: vi.fn(), edit: vi.fn(), remove: vi.fn(),
  };
  const { rerender, container } = render(<RecentLinks history={history} now={now} categoryIds={[]} query=""
    actions={actions} unavailable={false} />);
  expect(container.querySelectorAll(".link-card")).toHaveLength(20);
  const dates = [...container.querySelectorAll("time")];
  expect(dates[0].textContent).toBe("hace 5 minutos");
  expect(dates[1].textContent).toBe("ayer");
  expect(dates[0].getAttribute("datetime")).toBe(new Date(now - 300000).toISOString());
  expect(screen.queryByRole("button", { name: "Enlace 21" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Limpiar historial" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Enlace 1" }));
  expect(actions.open).toHaveBeenCalledWith(samples[0]);
  const historyActions = { clear: vi.fn(), forget: vi.fn() };
  rerender(<LocaleContext.Provider value={locales.en}>
    <RecentLinks history={history} now={now} categoryIds={[2]} query="orbita"
      actions={actions} unavailable={false} historyActions={historyActions} />
  </LocaleContext.Provider>);
  expect(container.querySelectorAll(".link-card")).toHaveLength(1);
  expect(screen.getByText("yesterday")).toBeTruthy();
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  fireEvent.click(screen.getByRole("button", { name: "Remove from recent links" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear history" }));
  expect(historyActions.forget).toHaveBeenCalledWith(2);
  expect(historyActions.clear).toHaveBeenCalledOnce();
  expect(actions.remove).not.toHaveBeenCalled();
});

it("uses the persisted history across views, fills the 20th slot and clears only after confirmation", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const start = Date.now() - 300000;
  const mock = mockLibrary(defaultPreferences, true, Array.from({ length: 25 }, (_, index) => ({
    id: index + 1, openedAt: start - Math.floor(index / 2) * 7200000,
  })));
  const { container, unmount } = render(<App />);
  fireEvent.click(nav().getByRole("button", { name: "Enlaces" }));
  await panel().findByRole("button", { name: "Enlace 1" });
  selectTab("Recientes");
  const visible = () => [...container.querySelectorAll(".link-card__title")].map((title) => title.textContent);
  expect(visible()).toHaveLength(20);
  expect(visible().slice(0, 3)).toEqual(["Enlace 1", "Enlace 2", "Enlace 3"]);
  expect(visible()).not.toContain("Enlace 21");
  fireEvent.change(panel().getByRole("searchbox"), { target: { value: "Enlace 25" } });
  expect(panel().getByRole("heading", { name: "Ningún enlace coincide con la búsqueda o los filtros" })).toBeTruthy();
  fireEvent.change(panel().getByRole("searchbox"), { target: { value: "" } });

  const first = container.querySelector<HTMLDetailsElement>(".link-card details")!;
  first.open = true;
  fireEvent(first, new Event("toggle"));
  fireEvent.click(within(first).getByRole("button", { name: "Quitar de recientes" }));
  await waitFor(() => expect(visible()).toContain("Enlace 21"));
  expect(visible()).not.toContain("Enlace 1");
  expect(mock.links()[0].favorite).toBe(true);
  fireEvent.click(panel().getByRole("button", { name: "Enlace 21" }));
  await waitFor(() => expect(visible()[0]).toBe("Enlace 21"));
  expect(mock.history().filter((row) => row.id === 21)).toHaveLength(1);
  selectTab("Favoritos");
  fireEvent.click(panel().getByRole("button", { name: "Enlace 1" }));
  selectTab("Recientes");
  await waitFor(() => expect(visible()).toContain("Enlace 1"));
  expect(visible()).toHaveLength(20);
  expect(mock.reads()).toBe(1);
  expect(ipc.mock.calls.filter(([command]) => command === "catalog_list")).toHaveLength(1);

  selectTab("Por serie");
  const sort = panel().getByRole("combobox", { name: "Ordenar series por" });
  const firstSeries = () => container.querySelector(".link-series-card")?.getAttribute("data-series-id");
  fireEvent.change(sort, { target: { value: "recent_asc" } });
  expect(firstSeries()).toBe("25");
  fireEvent.click(container.querySelector<HTMLButtonElement>('[data-series-id="21"]')!);
  const lookup = panel().getByRole("button", { name: "Enlace 21" });
  fireEvent.click(lookup);
  await waitFor(() => expect(mock.history()[0].id).toBe(21));
  expect(panel().getByRole("heading", { name: "Serie 021" })).toBeTruthy();
  expect(panel().getByRole("button", { name: "Enlace 21" })).toBe(lookup);
  fireEvent.click(panel().getByRole("button", { name: "Volver a las series" }));
  fireEvent.change(panel().getByRole("combobox", { name: "Ordenar series por" }), { target: { value: "recent_desc" } });
  expect(["1", "21"]).toContain(firstSeries());
  await waitFor(() => expect(mock.saved().linkViews.series.sortBy).toBe("recent_desc"));
  unmount();

  const restarted = render(<App />);
  fireEvent.click(nav().getByRole("button", { name: "Enlaces" }));
  await panel().findByRole("button", { name: "Enlace 1" });
  selectTab("Por serie");
  expect(panel().getByRole<HTMLSelectElement>("combobox", { name: "Ordenar series por" }).value).toBe("recent_desc");
  selectTab("Recientes");
  expect(restarted.container.querySelectorAll(".link-card")).toHaveLength(20);
  const clear = () => fireEvent.click(panel().getByRole("button", { name: "Limpiar historial" }));
  clear();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
  expect(mock.history()).toHaveLength(25);
  clear();
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/Se conservarán los enlaces, los favoritos, las series y sus contenidos/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Limpiar historial" }));
  expect(await panel().findByRole("heading", { name: "Todavía no hay aperturas recientes" })).toBeTruthy();
  expect(mock.history()).toHaveLength(0);
  expect(mock.links()).toHaveLength(500);
  selectTab("Por serie");
  expect(restarted.container.querySelector(".link-series-card")?.getAttribute("data-series-id")).toBe("1");
}, 20000);

it("releases the recent clock and reuses the catalog through repeated navigation", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const setInterval = vi.spyOn(window, "setInterval");
  const clearInterval = vi.spyOn(window, "clearInterval");
  const addListener = vi.spyOn(window, "addEventListener");
  const removeListener = vi.spyOn(window, "removeEventListener");
  const mock = mockLibrary(defaultPreferences, false, [{ id: 1, openedAt: Date.now() }]);
  const { container, unmount } = render(<App />);
  fireEvent.click(nav().getByRole("button", { name: "Enlaces" }));
  await panel().findByRole("button", { name: "Enlace 1" });

  for (let pass = 0; pass < 8; pass++) {
    selectTab("Favoritos");
    fireEvent.click(panel().getByRole("button", { name: "Enlace 1" }));
    selectTab("Recientes");
    const search = panel().getByRole("searchbox");
    fireEvent.change(search, { target: { value: "sin coincidencias" } });
    expect(panel().queryByRole("button", { name: "Enlace 1" })).toBeNull();
    fireEvent.change(search, { target: { value: "" } });
    pickCategory("Vídeo");
    expect(panel().queryByRole("button", { name: "Enlace 1" })).toBeNull();
    fireEvent.click(panel().getByRole("checkbox", { name: "Vídeo" }));
    expect(panel().getByRole("button", { name: "Enlace 1" })).toBeTruthy();
    selectTab("Por serie");
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-series-id="1"]')!);
    expect(panel().getByRole("button", { name: "Enlace 1" })).toBeTruthy();
    fireEvent.click(panel().getByRole("button", { name: "Volver a las series" }));
    selectTab("Todos");
    expect(panel().getByRole("button", { name: "Enlace 1" })).toBeTruthy();
    await act(async () => {});
  }

  unmount();
  const recentTimers = setInterval.mock.calls.flatMap(([, ms], index) =>
    ms === 15000 ? [setInterval.mock.results[index].value] : [],
  );
  const focusListeners = addListener.mock.calls.flatMap(([event, handler]) => event === "focus" ? [handler] : []);
  expect(recentTimers).toHaveLength(8);
  expect(focusListeners).toHaveLength(8);
  for (const timer of recentTimers) expect(clearInterval).toHaveBeenCalledWith(timer);
  for (const listener of focusListeners) expect(removeListener).toHaveBeenCalledWith("focus", listener);
  expect(mock.history()).toHaveLength(1);
  expect(mock.reads()).toBe(1);
  expect(ipc.mock.calls.filter(([command]) => command === "catalog_list")).toHaveLength(1);
}, 20000);

it("updates relative dates on the client and accommodates clock changes", () => {
  vi.useFakeTimers();
  try {
    const start = new Date(2026, 11, 4, 16).getTime();
    vi.setSystemTime(start);
    const links = fixture().links;
    const actions: LinkCardActions = {
      open: vi.fn(), navigate: vi.fn(), favorite: vi.fn(), copy: vi.fn(), edit: vi.fn(), remove: vi.fn(),
    };
    const history = [
      { link: links[0], openedAt: start + 5000 },
      { link: links[1], openedAt: start - 14 * 86400000 },
      { link: links[2], openedAt: start - 32 * 86400000 },
    ];
    const originalCalls = ipc.mock.calls.length;
    const { unmount } = render(<RecentLinks history={history} query="" categoryIds={[]} actions={actions} unavailable={false} />);
    expect(screen.getByText("Ahora mismo")).toBeTruthy();
    expect(screen.getByText("hace 2 semanas")).toBeTruthy();
    expect(screen.getByText("hace 1 mes")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(75000); });
    expect(screen.getByText("hace 1 minuto")).toBeTruthy();
    expect(ipc.mock.calls).toHaveLength(originalCalls);
    unmount();
  } finally {
    vi.useRealTimers();
  }
});
