import { describe, it, expect, beforeAll, vi } from "vitest";
import { createTables } from "../../../src/db/schema";

const { testDb, dbMock } = vi.hoisted(() => {
  const Database = require("better-sqlite3");
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");

  // Create full schema upfront
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, email TEXT, password_hash TEXT, role TEXT);
    CREATE TABLE trips (id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT, start_date TEXT, end_date TEXT);
    CREATE TABLE collab_unread_cursor (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      last_seen_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, trip_id, channel)
    );
    CREATE INDEX idx_collab_unread_cursor_user ON collab_unread_cursor(user_id, trip_id);
    CREATE TABLE collab_messages (
      id INTEGER PRIMARY KEY,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE collab_notes (
      id INTEGER PRIMARY KEY,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      content TEXT,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE collab_polls (
      id INTEGER PRIMARY KEY,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      question TEXT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE collab_stash (
      id INTEGER PRIMARY KEY,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const mock = { db };

  return { testDb: db, dbMock: mock };
});

vi.mock("../../../src/db/database", () => dbMock);

describe("collab_unread_cursor migration", () => {
  beforeAll(() => {
    createTables(testDb);
  });

  it("creates the table with expected columns", async () => {
    const cols = testDb
      .prepare("PRAGMA table_info('collab_unread_cursor')")
      .all() as Array<{ name: string }>;
    const names = cols.map((c) => c.name).sort();
    expect(names).toEqual(["channel", "last_seen_at", "trip_id", "user_id"]);
  });
});

describe("collabUnreadService", () => {
  beforeAll(() => {
    createTables(testDb);
    testDb.exec(`
      INSERT OR IGNORE INTO users (id, username, email, password_hash, role) VALUES (1, 'alice', 'a@x', 'h', 'user');
      INSERT OR IGNORE INTO users (id, username, email, password_hash, role) VALUES (2, 'bob', 'b@x', 'h', 'user');
      INSERT OR IGNORE INTO trips (id, user_id, name, start_date, end_date) VALUES (1, 1, 'T', '2026-06-01', '2026-06-02');
    `);
  });

  it("returns zero counts for fresh user (no cursor row)", async () => {
    const svc = await import("../../../src/services/collabUnreadService");
    const result = svc.getUnreadCounts(1, 2);
    expect(result).toEqual({ chat: 0, notes: 0, polls: 0, stash: 0 });
  });

  it("counts items created after last_seen_at", async () => {
    const now = Date.now();
    testDb
      .prepare(
        "INSERT OR REPLACE INTO collab_unread_cursor (user_id, trip_id, channel, last_seen_at) VALUES (?,?,?,?)",
      )
      .run(2, 1, "chat", now - 1000);
    testDb
      .prepare(
        "INSERT INTO collab_messages (trip_id, user_id, text, created_at) VALUES (?, ?, ?, datetime('now'))",
      )
      .run(1, 1, "hi");
    const svc = await import("../../../src/services/collabUnreadService");
    const result = svc.getUnreadCounts(1, 2);
    expect(result.chat).toBe(1);
  });

  it("markSeen upserts cursor to now", async () => {
    const svc = await import("../../../src/services/collabUnreadService");
    svc.markSeen(1, 2, "notes");
    const row = testDb
      .prepare(
        "SELECT last_seen_at FROM collab_unread_cursor WHERE user_id=? AND trip_id=? AND channel=?",
      )
      .get(2, 1, "notes") as { last_seen_at: number };
    expect(row.last_seen_at).toBeGreaterThan(Date.now() - 5000);
  });

  it("rejects unknown channel", async () => {
    const svc = await import("../../../src/services/collabUnreadService");
    expect(() => svc.markSeen(1, 2, "invalid" as never)).toThrow(/channel/);
  });
});

describe("collabUnreadService — edge cases", () => {
  it("does not count the viewing user's own messages", () => {
    const svc = require("../../../src/services/collabUnreadService");
    // alice (userId=1) sends; check for alice — should stay 0
    testDb
      .prepare(
        "INSERT INTO collab_messages (trip_id, user_id, text, created_at) VALUES (?, ?, ?, datetime('now'))",
      )
      .run(1, 1, "self-post");
    expect(svc.getUnreadCounts(1, 1).chat).toBe(0);
  });

  it("counts independently across all four channels", () => {
    const svc = require("../../../src/services/collabUnreadService");
    const before = Date.now() - 2000;
    testDb
      .prepare("INSERT OR REPLACE INTO collab_unread_cursor VALUES (?,?,?,?)")
      .run(2, 1, "notes", before);
    testDb
      .prepare("INSERT OR REPLACE INTO collab_unread_cursor VALUES (?,?,?,?)")
      .run(2, 1, "polls", before);
    testDb
      .prepare(
        "INSERT INTO collab_notes (trip_id, user_id, content, updated_at) VALUES (?, ?, ?, datetime('now'))",
      )
      .run(1, 1, "n1");
    testDb
      .prepare(
        "INSERT INTO collab_polls (trip_id, user_id, question, options, created_at) VALUES (?, ?, ?, ?, datetime('now'))",
      )
      .run(1, 1, "q?", "[]");
    const counts = svc.getUnreadCounts(1, 2);
    expect(counts.notes).toBeGreaterThanOrEqual(1);
    expect(counts.polls).toBeGreaterThanOrEqual(1);
    expect(counts.chat).toBe(0); // no cursor set = 0 epoch, but no new messages from alice
  });

  it("markSeen accepts all four valid channels without throwing", () => {
    const svc = require("../../../src/services/collabUnreadService");
    for (const ch of ["chat", "notes", "polls", "stash"]) {
      expect(() => svc.markSeen(1, 1, ch)).not.toThrow();
    }
  });
});
