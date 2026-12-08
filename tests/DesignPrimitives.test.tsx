import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IconButton } from "../src/components/IconButton";
import { EpisodeProgress } from "../src/features/content/WatchControls";
import { CollapsibleDescription } from "../src/features/content/CollapsibleDescription";
import { LocaleContext, locales } from "../src/locales/locale";

afterEach(cleanup);

it("keeps icon actions named, non-submitting, and disabled when unavailable", () => {
  const submit = vi.fn((event) => event.preventDefault());
  const activate = vi.fn();
  render(<form onSubmit={submit}>
    <IconButton label="Open entry" tooltip="Open" onClick={activate}>↗</IconButton>
    <IconButton label="Unavailable" disabled onClick={activate}>×</IconButton>
  </form>);

  const open = screen.getByRole("button", { name: "Open entry" });
  expect(open.getAttribute("title")).toBe("Open");
  open.click();
  screen.getByRole("button", { name: "Unavailable" }).click();
  expect(activate).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
});

it("keeps localized stepper labels and exposes progress only when the total is known", () => {
  const step = vi.fn();
  const view = (total: number | null, seen = 0) => <LocaleContext.Provider value={locales.en}>
    <EpisodeProgress busy={false} seen={seen} totalEpisodes={total} onStep={step} />
  </LocaleContext.Provider>;
  const { rerender } = render(view(null));
  const { decrement, increment, progress } = locales.en.t.watch;
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: decrement }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: increment }));
  expect(step).toHaveBeenCalledWith(1);

  rerender(view(12));
  const bar = screen.getByRole<HTMLProgressElement>("progressbar", { name: progress });
  expect(bar.max).toBe(12);
  expect(bar.value).toBe(0);

  rerender(view(12, 6));
  expect(screen.getByRole("progressbar", { name: progress })).toBe(bar);
  expect(bar.value).toBe(6);
  const fill = bar.parentElement?.querySelector<HTMLElement>(".watch__progress-fill");
  expect(fill?.getAttribute("aria-hidden")).toBe("true");
  expect(fill?.style.getPropertyValue("--watch-fraction")).toBe("0.5");
});

it("keeps whole words in the excerpt and focus on the disclosure when toggled", () => {
  const start = "hello ".repeat(41).trim();
  const full = start + " extraordinary-longword resolution";
  const view = (text: string) => <LocaleContext.Provider value={locales.en}>
    <CollapsibleDescription text={text} />
  </LocaleContext.Provider>;
  const { rerender } = render(view(full));
  expect(screen.getByText(start + "…").textContent).toBe(start + "…");
  const toggle = screen.getByRole("button", { name: "Read more" });
  toggle.focus();
  fireEvent.click(toggle);
  expect(screen.getByText(full).textContent).toBe(full);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(toggle);
  expect(document.activeElement).toBe(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  rerender(view("Short description"));
  expect(screen.queryByRole("button")).toBeNull();
});
