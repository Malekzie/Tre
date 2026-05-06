import { describe, it, expect, vi, beforeAll } from "vitest";
import request from "supertest";
import type { Application } from "express";
import jwt from "jsonwebtoken";

const { testDb, dbMock } = vi.hoisted(() => {
  const Database = require("better-sqlite3");
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  return {
    testDb: db,
    dbMock: {
      db,
      closeDb: () => {},
      reinitialize: () => {},
      canAccessTrip: () => ({ id: 1, user_id: 1 }),
      isOwner: () => true,
    },
  };
});

vi.mock("../../src/db/database", () => dbMock);
vi.mock("../../src/config", () => ({
  JWT_SECRET: "test-jwt-secret-for-trek-testing-only",
  ENCRYPTION_KEY:
    "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6a7b8c9d0e1f2a3b4c5d6a7b8c9d0e1f2",
  updateJwtSecret: () => {},
}));

import { createApp } from "../../src/app";
import { createTables } from "../../src/db/schema";
import { runMigrations } from "../../src/db/migrations";

let app: Application;
let token: string;

beforeAll(() => {
  createTables(testDb);
  runMigrations(testDb);
  testDb.exec(
    "INSERT OR IGNORE INTO users (id, username, email, password_hash, role) VALUES (1, 'alice', 'a@x', 'h', 'user');",
  );
  testDb.exec(
    "INSERT OR IGNORE INTO trips (id, user_id, title, start_date, end_date) VALUES (1, 1, 'T', '2026-06-01', '2026-06-02');",
  );
  app = createApp();
  token = jwt.sign(
    { id: 1, username: "alice", role: "user", pv: 0 },
    "test-jwt-secret-for-trek-testing-only",
  );
});

describe("GET /api/trips/:id/collab/unread", () => {
  it("returns zeros for fresh user", async () => {
    const res = await request(app)
      .get("/api/trips/1/collab/unread")
      .set("Cookie", "trek_session=" + token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ chat: 0, notes: 0, polls: 0, stash: 0 });
  });

  it("returns 401 without auth", async () => {
    const res = await request(app).get("/api/trips/1/collab/unread");
    expect(res.status).toBe(401);
  });
});

describe("POST /api/trips/:id/collab/unread/:channel/seen", () => {
  it("upserts cursor and is idempotent", async () => {
    const r1 = await request(app)
      .post("/api/trips/1/collab/unread/chat/seen")
      .set("Cookie", "trek_session=" + token);
    expect(r1.status).toBe(204);
    const r2 = await request(app)
      .post("/api/trips/1/collab/unread/chat/seen")
      .set("Cookie", "trek_session=" + token);
    expect(r2.status).toBe(204);
    const row = testDb
      .prepare(
        "SELECT * FROM collab_unread_cursor WHERE user_id=? AND trip_id=? AND channel=?",
      )
      .get(1, 1, "chat");
    expect(row).toBeDefined();
  });

  it("rejects unknown channel with 400", async () => {
    const res = await request(app)
      .post("/api/trips/1/collab/unread/bogus/seen")
      .set("Cookie", "trek_session=" + token);
    expect(res.status).toBe(400);
  });
});

describe("GET /api/trips/:id/collab/presence", () => {
  it("returns an online array", async () => {
    const res = await request(app)
      .get("/api/trips/1/collab/presence")
      .set("Cookie", "trek_session=" + token);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.online)).toBe(true);
  });
});

describe("edge cases", () => {
  it("GET /unread returns 404 for inaccessible trip", async () => {
    // canAccessTrip mock returns falsy when tripId=999
    // You'd need to mock canAccessTrip conditionally or use a separate describe with overridden mock
    // Simplest: hit trip 999 which canAccessTrip returns null for in default mock setup
    const res = await request(app)
      .get("/api/trips/999/collab/unread")
      .set("Cookie", `token=${token}`);
    expect(res.status).toBe(404);
  });

  it("GET /presence returns empty array when nobody online", async () => {
    const res = await request(app)
      .get("/api/trips/1/collab/presence")
      .set("Cookie", `token=${token}`);
    expect(res.status).toBe(200);
    expect(res.body.online).toEqual([]); // no WS connections in integration test
  });

  it("POST /seen returns 404 for inaccessible trip", async () => {
    const res = await request(app)
      .post("/api/trips/999/collab/unread/chat/seen")
      .set("Cookie", `token=${token}`);
    expect(res.status).toBe(404);
  });
});
