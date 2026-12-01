import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TopBar } from "../src/ui";
import type { User } from "../src/types";

const user = (spoilers: boolean) => ({ id: "u", name: "Bi", settings: { spoilers } }) as User;

afterEach(cleanup);

describe("top bar spoiler eye", () => {
  it("shows the spoilers state and flips it", () => {
    const set = vi.fn();
    render(<TopBar title="x" user={user(false)} onSpoilers={set} />);
    const b = screen.getByRole("button", { name: "Show spoilers" });
    expect(b.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(b);
    expect(set).toHaveBeenCalledWith(true);
  });
  it("offers to hide when spoilers are on", () => {
    const set = vi.fn();
    render(<TopBar title="x" user={user(true)} onSpoilers={set} />);
    fireEvent.click(screen.getByRole("button", { name: "Hide spoilers" }));
    expect(set).toHaveBeenCalledWith(false);
  });
  it("is absent without a handler", () => {
    render(<TopBar title="x" user={user(false)} />);
    expect(screen.queryByRole("button", { name: /spoilers/ })).toBeNull();
  });
});

describe("top bar spoiler hint", () => {
  it("says what changed after a tap", () => {
    render(<TopBar title="x" user={user(false)} onSpoilers={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Show spoilers" }));
    expect(screen.getByRole("status").textContent).toBe("Spoilers shown");
  });
});
