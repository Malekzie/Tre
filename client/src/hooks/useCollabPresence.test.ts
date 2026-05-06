import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

vi.mock("../api/client", () => ({
  collabApi: { getPresence: vi.fn().mockResolvedValue({ online: [1, 2] }) },
}));
const wsListeners: Array<(e: Record<string, unknown>) => void> = [];
vi.mock("../api/websocket", () => ({
  addListener: (fn: (e: Record<string, unknown>) => void) => {
    wsListeners.push(fn);
  },
  removeListener: (fn: (e: Record<string, unknown>) => void) => {
    const i = wsListeners.indexOf(fn);
    if (i >= 0) wsListeners.splice(i, 1);
  },
}));

import { useCollabPresence } from "./useCollabPresence";

describe("useCollabPresence", () => {
  beforeEach(() => {
    wsListeners.length = 0;
  });

  it("fetches initial presence and exposes a Set", async () => {
    const { result } = renderHook(() => useCollabPresence(1));
    await waitFor(() => expect(result.current.size).toBe(2));
    expect(result.current.has(1)).toBe(true);
    expect(result.current.has(2)).toBe(true);
  });

  it("updates on presence:update for the trip", async () => {
    const { result } = renderHook(() => useCollabPresence(1));
    await waitFor(() => expect(result.current.size).toBe(2));
    act(() => {
      wsListeners.forEach((fn) =>
        fn({ type: "presence:update", tripId: 1, online: [1, 2, 3] }),
      );
    });
    expect(result.current.has(3)).toBe(true);
  });

  it("ignores presence:update for other trips", async () => {
    const { result } = renderHook(() => useCollabPresence(1));
    await waitFor(() => expect(result.current.size).toBe(2));
    act(() => {
      wsListeners.forEach((fn) =>
        fn({ type: "presence:update", tripId: 99, online: [9] }),
      );
    });
    expect(result.current.has(9)).toBe(false);
  });

  it("silently degrades when API throws", async () => {
    const { collabApi } = await import("../api/client");
    vi.mocked(collabApi.getPresence).mockRejectedValueOnce(
      new Error("network"),
    );
    const { result } = renderHook(() => useCollabPresence(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(result.current.size).toBe(0); // stays empty, no throw
  });

  it("removes listener on unmount", async () => {
    const { addListener, removeListener } = await import("../api/websocket");
    const { unmount } = renderHook(() => useCollabPresence(1));
    expect(vi.mocked(addListener).mock.calls.length).toBeGreaterThan(0);
    unmount();
    expect(vi.mocked(removeListener).mock.calls.length).toBeGreaterThan(0);
  });
});
