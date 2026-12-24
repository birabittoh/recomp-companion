import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";

let view: typeof import("../src/views/install");
let install: typeof import("../src/install");

beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  install = await import("../src/install");
  view = await import("../src/views/install");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function offer(outcome: "accepted" | "dismissed") {
  const prompt = vi.fn(async () => {});
  const e = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome }) });
  act(() => void window.dispatchEvent(e));
  return prompt;
}
const both = () => render(<><view.InstallCard /><view.InstallRow /></>);

describe("install", () => {
  test("each browser's own way", () => {
    expect(install.manualWay(IPHONE, 5, false)).toBe("ios");
    expect(install.manualWay(MAC, 5, false)).toBe("ios");
    expect(install.manualWay(MAC, 0, false)).toBe("mac");
    expect(install.manualWay(MAC.replace("Version/18.5", "Version/16.6"), 0, false)).toBeNull();
    expect(install.manualWay("Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0", 5, false)).toBe("firefox");
    expect(install.manualWay("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0", 0, false)).toBeNull();
    expect(install.manualWay("Mozilla/5.0 (Linux; Android 10; K) Chrome/140.0.0.0 Mobile Safari/537.36", 5, true)).toBe("menu");
  });

  test("nothing shows until the browser offers it, and nothing once installed", async () => {
    both();
    expect(screen.queryByText("Install the app")).toBeNull();
    const prompt = offer("accepted");
    expect(screen.getAllByText("Install the app")).toHaveLength(2);
    await act(async () => void fireEvent.click(screen.getAllByText("Install")[0]));
    expect(prompt).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByText("Install the app")).toBeNull());
  });

  test("a refusal puts the card away for good, the settings row returns with the next offer", async () => {
    both();
    offer("dismissed");
    fireEvent.click(screen.getAllByText("Install")[0]);
    await waitFor(() => expect(localStorage.getItem("rcomp:install-dismissed")).toBe("1"));
    offer("dismissed");
    expect(screen.getAllByText("Install the app")).toHaveLength(1);
  });

  test("closing the card leaves the row", () => {
    both();
    offer("accepted");
    fireEvent.click(screen.getByLabelText("Close"));
    expect(screen.getAllByText("Install the app")).toHaveLength(1);
  });

  test("the installed app shows neither", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("standalone") }));
    both();
    offer("accepted");
    expect(screen.queryByText("Install the app")).toBeNull();
  });
});
