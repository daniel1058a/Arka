import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HomeBannerCarousel } from "../src/features/library/HomeBannerCarousel";
import type { Series } from "../src/services/catalog";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (key: string) => "/image/" + key, isTauri: () => false }));

function series(id: number, withBanner = true): Series {
  return {
    id, title: "Serie " + id, ratingAverage: id === 1 ? 8.5 : null,
    banner: withBanner ? { key: "banner-" + id, x: 20, y: 85, width: 1920, height: 800 } : null,
    contents: [], genreIds: [], coverKey: null, panoramaKey: null, favorite: false,
    description: "", createdAt: "", updatedAt: "",
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function current(container: HTMLElement) {
  return container.querySelector<HTMLImageElement>(".home-banner__image[data-active=true]");
}

async function load(image: HTMLImageElement) {
  await act(async () => { fireEvent.load(image); });
}

function finishFade(image: HTMLImageElement) {
  const event = new Event("transitionend", { bubbles: true });
  Object.defineProperty(event, "propertyName", { value: "opacity" });
  fireEvent(image, event);
}

function featured() {
  return within(screen.getByRole("region", { name: "Series destacadas" }));
}

function dot() {
  return featured().getAllByRole("button", { name: /^Mostrar /, current: true })[0].getAttribute("aria-label");
}

function names() {
  return featured().getAllByRole("button", { name: /^Mostrar / }).map((el) => el.getAttribute("aria-label"));
}

describe("home banners", () => {
  it("omits an empty carousel and displays one banner without navigation", async () => {
    const onOpen = vi.fn();
    const draw = (items: Series[]) => <HomeBannerCarousel series={items} visible suspended={false} onOpen={onOpen} />;
    const ui = render(draw([series(1, false)]));
    expect(ui.container.querySelector(".home-banner")).toBeNull();
    ui.rerender(draw([series(1)]));
    expect(screen.queryByRole("region", { name: "Series destacadas" })).toBeNull();
    await load(current(ui.container)!);
    expect(featured().getByText("★ 8,5/10")).toBeTruthy();
    expect(featured().queryByRole("button", { name: "Siguiente banner" })).toBeNull();
    expect(featured().queryByRole("button", { name: /^Mostrar / })).toBeNull();
    expect(current(ui.container)?.style.objectPosition).toBe("20% 85%");
    expect(featured().getAllByRole("button")).toHaveLength(2);
    fireEvent.click(featured().getByRole("button", { name: "Serie 1" }));
    fireEvent.click(featured().getByRole("button", { name: "Abrir serie · Serie 1" }));
    expect(onOpen.mock.calls).toEqual([[1], [1]]);
  });

  it("starts after five seconds, waits for decoding, and retains a loaded outgoing image", async () => {
    vi.useFakeTimers();
    const items = [series(1), series(2), series(3)];
    const { container } = render(<HomeBannerCarousel series={items} visible suspended={false} onOpen={() => {}} />);
    const first = current(container)!;
    const next = container.querySelector<HTMLImageElement>(".home-banner__image[data-active=false]")!;
    await load(first);
    const firstDot = dot();
    act(() => vi.advanceTimersByTime(4_999));
    expect(dot()).toBe(firstDot);
    act(() => vi.advanceTimersByTime(1));
    expect(dot()).toBe(firstDot);
    await load(next);
    expect(dot()).not.toBe(firstDot);
    expect(current(container)).toBe(next);
    expect(first.isConnected).toBe(true);
    expect(first.dataset.active).toBe("false");
    finishFade(first);
    expect(first.isConnected).toBe(false);
    expect(featured().getAllByRole("button", { name: /^Mostrar / })).toHaveLength(3);
  });

  it.each([5, 10, 14])("selects up to ten distinct banners from %i eligible series", async (count) => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const items = Array.from({ length: count }, (_, index) => series(index + 1));
    const { container } = render(<HomeBannerCarousel series={[...items, series(99, false)]}
      visible suspended={false} onOpen={() => {}} />);
    await load(current(container)!);
    expect(names()).toHaveLength(Math.min(count, 10));
    expect(new Set(names()).size).toBe(Math.min(count, 10));
    expect(names()).not.toContain("Mostrar Serie 99");
    expect(dot()).toBe("Mostrar Serie 2");
    const images = [...container.querySelectorAll<HTMLImageElement>(".home-banner__image")];
    expect(images).toHaveLength(2);
    expect(images.every((image) => image.src.endsWith("?variant=home"))).toBe(true);
  });

  it("draws a fresh selection on a new session and can reuse series from a previous session", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const items = Array.from({ length: 14 }, (_, index) => series(index + 1));
    const draw = () => <HomeBannerCarousel series={items} visible suspended={false} onOpen={() => {}} />;
    const first = render(draw());
    await load(current(first.container)!);
    const previous = names();
    first.unmount();
    random.mockReturnValue(.999);
    const second = render(draw());
    await load(current(second.container)!);
    expect(names()).not.toEqual(previous);
    expect(names().some((name) => previous.includes(name))).toBe(true);
  });

  it("keeps the active slide and its ten distinct indicators across navigation", async () => {
    vi.useFakeTimers();
    const items = Array.from({ length: 14 }, (_, index) => series(index + 1));
    const draw = (visible: boolean, catalog: Series[]) =>
      <HomeBannerCarousel visible={visible} series={catalog} suspended={false} onOpen={() => {}} />;
    const ui = render(draw(true, items));
    await load(current(ui.container)!);
    const original = names();
    const initial = dot();
    expect(new Set(original).size).toBe(10);
    fireEvent.click(featured().getAllByRole("button", { name: /^Mostrar / }).at(-1)!);
    const destination = [...ui.container.querySelectorAll<HTMLImageElement>(".home-banner__image")].at(-1)!;
    await load(destination);
    const chosen = dot();
    expect(chosen).not.toBe(initial);
    ui.rerender(draw(false, items));
    act(() => vi.advanceTimersByTime(20_000));
    expect(screen.queryByRole("region", { name: "Series destacadas" })).toBeNull();
    ui.rerender(draw(true, [...items, series(15)]));
    expect(dot()).toBe(chosen);
    expect(names()).toEqual(original);
    fireEvent.click(featured().getByRole("button", { name: "Siguiente banner" }));
    expect(dot()).toBe(initial);
    fireEvent.click(featured().getByRole("button", { name: "Banner anterior" }));
    expect(dot()).toBe(chosen);
  });

  it("rotates through ten banners with bounded preloading and waits for a remounted image", async () => {
    vi.useFakeTimers();
    const items = Array.from({ length: 10 }, (_, index) => series(index + 1));
    const { container } = render(<HomeBannerCarousel series={items} visible suspended={false} onOpen={() => {}} />);
    const images = () => [...container.querySelectorAll<HTMLImageElement>(".home-banner__image")];
    const first = current(container)!;
    await load(first);
    const initial = dot();
    const seen = new Set([initial]);
    for (let turn = 0; turn < 10; turn++) {
      const outgoing = current(container)!;
      const upcoming = images().find((image) => image !== outgoing)!;
      expect(images()).toHaveLength(2);
      if (turn === 9) {
        expect(upcoming.src).toBe(first.src);
        expect(upcoming).not.toBe(first);
        act(() => vi.advanceTimersByTime(5_000));
        expect(current(container)).toBe(outgoing);
        await load(upcoming);
      } else {
        await load(upcoming);
        act(() => vi.advanceTimersByTime(5_000));
      }
      expect(current(container)).toBe(upcoming);
      expect(images()).toHaveLength(3);
      finishFade(outgoing);
      expect(images()).toHaveLength(2);
      seen.add(dot());
    }
    expect(seen.size).toBe(10);
    expect(dot()).toBe(initial);
  });

  it("pauses while the document is hidden or the user is on the controls and restarts the interval", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const items = [series(1), series(2), series(3)];
    const { container } = render(<HomeBannerCarousel series={items} visible suspended={false} onOpen={() => {}} />);
    const first = current(container)!;
    const next = container.querySelector<HTMLImageElement>(".home-banner__image[data-active=false]")!;
    await load(first);
    await load(next);
    const initial = dot();
    act(() => vi.advanceTimersByTime(3_000));
    visibility.mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    act(() => vi.advanceTimersByTime(10_000));
    expect(dot()).toBe(initial);
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    const controls = container.querySelector(".home-banner__controls")!;
    fireEvent.mouseEnter(controls);
    act(() => vi.advanceTimersByTime(10_000));
    expect(dot()).toBe(initial);
    fireEvent.mouseLeave(controls);
    act(() => vi.advanceTimersByTime(4_999));
    expect(dot()).toBe(initial);
    act(() => vi.advanceTimersByTime(1));
    expect(dot()).not.toBe(initial);
  });

  it("skips unavailable files and defaults to manual navigation with reduced motion", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const items = [series(1), series(2), series(3)];
    const { container } = render(<HomeBannerCarousel series={items} visible suspended={false} onOpen={() => {}} />);
    const unavailable = current(container)!;
    fireEvent.error(unavailable);
    await load(current(container)!);
    await load(container.querySelector<HTMLImageElement>(".home-banner__image[data-active=false]")!);
    expect(unavailable.isConnected).toBe(false);
    expect(featured().getAllByRole("button", { name: /^Mostrar / })).toHaveLength(2);
    const initial = dot();
    act(() => vi.advanceTimersByTime(15_000));
    expect(dot()).toBe(initial);
    expect(featured().getByRole("button", { name: "Reanudar rotación de banners" })).toBeTruthy();
    fireEvent.click(featured().getByRole("button", { name: "Siguiente banner" }));
    expect(dot()).not.toBe(initial);
  });
});
