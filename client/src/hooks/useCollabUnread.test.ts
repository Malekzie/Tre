import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

vi.mock("../api/client", () => ({
  collabApi: {
    getUnread: vi
      .fn()
      .mockResolvedValue({ chat: 3, notes: 0, polls: 1, stash: 0 }),
    markSeen: vi.fn().mockResolvedValue(undefined),
  },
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

import { useCollabUnread } from "./useCollabUnread";
import { collabApi } from "../api/client";

describe("useCollabUnread", () => {
  beforeEach(() => {
    wsListeners.length = 0;
    vi.mocked(collabApi.markSeen).mockClear();
  });

  it("fetches initial counts", async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.chat).toBe(3));
    expect(result.current.counts.polls).toBe(1);
  });

  it("bumps chat on message:created for this trip", async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.chat).toBe(3));
    act(() => {
      wsListeners.forEach((fn) => fn({ type: "message:created", tripId: 1 }));
    });
    expect(result.current.counts.chat).toBe(4);
  });

  it("ignores events for other trips", async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.chat).toBe(3));
    act(() => {
      wsListeners.forEach((fn) => fn({ type: "message:created", tripId: 99 }));
    });
    expect(result.current.counts.chat).toBe(3);
  });

  it("markChannelSeen zeroes the count and calls API", async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.chat).toBe(3));
    await act(async () => {
      await result.current.markChannelSeen("chat");
    });
    expect(result.current.counts.chat).toBe(0);
    expect(collabApi.markSeen).toHaveBeenCalledWith(1, "chat");
  });

  it("bumps notes on note:created and note:updated", async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.notes).toBe(0));
    act(() => {
      wsListeners.forEach((fn) => fn({ type: "note:created", tripId: 1 }));
    });
    expect(result.current.counts.notes).toBe(1);
    act(() => {
      wsListeners.forEach((fn) => fn({ type: "note:updated", tripId: 1 }));
    });
    expect(result.current.counts.notes).toBe(2);
  });

  it("bumps polls on poll:created", async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.polls).toBe(1));
    act(() => {
      wsListeners.forEach((fn) => fn({ type: "poll:created", tripId: 1 }));
    });
    expect(result.current.counts.polls).toBe(2);
  });

  it("bumps stash on collab:stash:created", async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.stash).toBe(0));
    act(() => {
      wsListeners.forEach((fn) =>
        fn({ type: "collab:stash:created", tripId: 1 }),
      );
    });
    expect(result.current.counts.stash).toBe(1);
  });

  it("multiple bumps accumulate", async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.chat).toBe(3));
    act(() => {
      wsListeners.forEach((fn) => fn({ type: "message:created", tripId: 1 }));
      wsListeners.forEach((fn) => fn({ type: "message:created", tripId: 1 }));
    });
    expect(result.current.counts.chat).toBe(5);
  });

  it("silently degrades when API throws", async () => {
    const { collabApi } = await import("../api/client");
    vi.mocked(collabApi.getUnread).mockRejectedValueOnce(new Error("network"));
    const { result } = renderHook(() => useCollabUnread(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(result.current.counts).toEqual({
      chat: 0,
      notes: 0,
      polls: 0,
      stash: 0,
    });
  });
});
