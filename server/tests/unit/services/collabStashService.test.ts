import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

const { testDb, dbMock } = vi.hoisted(() => {
  const Database = require("better-sqlite3");
  const db = new Database(":memory:");
  const runSql = (sql: string) => db.exec(sql);
  runSql("PRAGMA foreign_keys = ON");

  const SCHEMA = `
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      email TEXT,
      password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'user',
      avatar TEXT
    );

    CREATE TABLE trips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      start_date TEXT,
      end_date TEXT,
      currency TEXT DEFAULT 'EUR'
    );

    CREATE TABLE days (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      day_number INTEGER NOT NULL,
      date TEXT,
      notes TEXT,
      title TEXT,
      UNIQUE(trip_id, day_number)
    );

    CREATE TABLE categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      color TEXT DEFAULT '#6366f1',
      icon TEXT DEFAULT '\u{1F4CD}',
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      color TEXT DEFAULT '#10b981',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE places (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      lat REAL,
      lng REAL,
      address TEXT,
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      price REAL,
      currency TEXT,
      reservation_status TEXT DEFAULT 'none',
      reservation_notes TEXT,
      reservation_datetime TEXT,
      place_time TEXT,
      end_time TEXT,
      duration_minutes INTEGER DEFAULT 60,
      notes TEXT,
      image_url TEXT,
      google_place_id TEXT,
      osm_id TEXT,
      website TEXT,
      phone TEXT,
      transport_mode TEXT DEFAULT 'walking',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE place_tags (
      place_id INTEGER NOT NULL REFERENCES places(id) ON DELETE CASCADE,
      tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
      PRIMARY KEY (place_id, tag_id)
    );

    CREATE TABLE day_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day_id INTEGER NOT NULL REFERENCES days(id) ON DELETE CASCADE,
      place_id INTEGER NOT NULL REFERENCES places(id) ON DELETE CASCADE,
      order_index INTEGER DEFAULT 0,
      notes TEXT,
      assignment_time TEXT,
      assignment_end_time TEXT,
      reservation_status TEXT DEFAULT 'none',
      reservation_notes TEXT,
      reservation_datetime TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE assignment_participants (
      assignment_id INTEGER NOT NULL REFERENCES day_assignments(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (assignment_id, user_id)
    );

    CREATE TABLE collab_stash_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      title TEXT,
      description TEXT,
      image_url TEXT,
      site_name TEXT,
      domain TEXT,
      kind TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      promoted_to TEXT,
      promoted_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE collab_stash_reactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stash_id INTEGER NOT NULL REFERENCES collab_stash_items(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(stash_id, user_id, emoji)
    );

    CREATE TABLE collab_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT DEFAULT 'General',
      title TEXT NOT NULL,
      content TEXT,
      color TEXT,
      website TEXT,
      pinned INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `;
  runSql(SCHEMA);

  function getPlaceWithTags(placeId: number | string | bigint) {
    const place = db
      .prepare(
        `SELECT p.*, c.name as category_name, c.color as category_color, c.icon as category_icon
         FROM places p
         LEFT JOIN categories c ON p.category_id = c.id
         WHERE p.id = ?`,
      )
      .get(placeId);
    if (!place) return null;
    const tags = db
      .prepare(
        `SELECT t.* FROM tags t JOIN place_tags pt ON t.id = pt.tag_id WHERE pt.place_id = ?`,
      )
      .all(placeId);
    return { ...place, tags };
  }

  const mock = { db, getPlaceWithTags };

  return { testDb: db, dbMock: mock };
});

vi.mock("../../../src/db/database", () => dbMock);

vi.mock("../../../src/services/collabService", () => ({
  fetchLinkPreview: vi.fn(async () => ({
    title: null,
    description: null,
    image: null,
  })),
}));

vi.mock("../../../src/services/assignmentService", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/services/assignmentService")
  >("../../../src/services/assignmentService");
  return {
    ...actual,
    createAssignment: vi.fn((...args: Parameters<typeof actual.createAssignment>) =>
      actual.createAssignment(...args),
    ),
  };
});

const TRIP_ID = 1;
const USER_ID = 1;
const OTHER_TRIP_ID = 2;

let DAY_ID = 0;
let OTHER_DAY_ID = 0;

beforeAll(() => {
  testDb
    .prepare(
      "INSERT INTO users (id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?)",
    )
    .run(USER_ID, "alice", "a@x", "h", "user");
  testDb
    .prepare(
      "INSERT INTO trips (id, user_id, title, start_date, end_date) VALUES (?, ?, ?, ?, ?)",
    )
    .run(TRIP_ID, USER_ID, "T1", "2026-06-01", "2026-06-03");
  testDb
    .prepare(
      "INSERT INTO trips (id, user_id, title, start_date, end_date) VALUES (?, ?, ?, ?, ?)",
    )
    .run(OTHER_TRIP_ID, USER_ID, "T2", "2026-07-01", "2026-07-03");

  const day = testDb
    .prepare("INSERT INTO days (trip_id, day_number, date) VALUES (?, ?, ?)")
    .run(TRIP_ID, 1, "2026-06-01");
  DAY_ID = Number(day.lastInsertRowid);

  const otherDay = testDb
    .prepare("INSERT INTO days (trip_id, day_number, date) VALUES (?, ?, ?)")
    .run(OTHER_TRIP_ID, 1, "2026-07-01");
  OTHER_DAY_ID = Number(otherDay.lastInsertRowid);
});

function insertStashItem(
  overrides: Partial<{
    url: string;
    title: string | null;
    description: string | null;
    image_url: string | null;
    domain: string | null;
    kind: string | null;
    status: string;
    promoted_to: string | null;
    promoted_id: number | null;
  }> = {},
) {
  const row = {
    url: "https://example.com/x",
    title: "Sample link",
    description: "desc",
    image_url: null,
    domain: "example.com",
    kind: "place",
    status: "open",
    promoted_to: null,
    promoted_id: null,
    ...overrides,
  };
  const result = testDb
    .prepare(
      `INSERT INTO collab_stash_items
        (trip_id, user_id, url, title, description, image_url, site_name, domain, kind, status, promoted_to, promoted_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      TRIP_ID,
      USER_ID,
      row.url,
      row.title,
      row.description,
      row.image_url,
      null,
      row.domain,
      row.kind,
      row.status,
      row.promoted_to,
      row.promoted_id,
    );
  return Number(result.lastInsertRowid);
}

function reset() {
  const stmts = [
    "DELETE FROM day_assignments",
    "DELETE FROM place_tags",
    "DELETE FROM places",
    "DELETE FROM collab_stash_items",
    "DELETE FROM collab_notes",
    "DELETE FROM tags",
  ];
  for (const s of stmts) testDb.prepare(s).run();
}

beforeEach(() => {
  reset();
});

describe("promoteStashItem with day assignment", () => {
  it("creates a place AND a day_assignments row when dayId is provided", async () => {
    const svc = await import("../../../src/services/collabStashService");
    const stashId = insertStashItem();

    const res: any = svc.promoteStashItem(TRIP_ID, stashId, USER_ID, "place", {
      dayId: DAY_ID,
    });

    expect(res.error).toBeUndefined();
    expect(res.promoted_to).toBe("place");
    expect(res.promoted_id).toBeTypeOf("number");
    expect(res.assignment).toBeTruthy();
    expect(res.assignment.id).toBeTypeOf("number");
    expect(res.assignment.place_id).toBe(res.promoted_id);
    expect(res.assignment.day_id).toBe(DAY_ID);

    const stashRow = testDb
      .prepare(
        "SELECT status, promoted_to, promoted_id FROM collab_stash_items WHERE id = ?",
      )
      .get(stashId) as {
      status: string;
      promoted_to: string;
      promoted_id: number;
    };
    expect(stashRow.status).toBe("promoted");
    expect(stashRow.promoted_to).toBe("place");
    expect(stashRow.promoted_id).toBe(res.promoted_id);

    const assignmentRow = testDb
      .prepare("SELECT * FROM day_assignments WHERE id = ?")
      .get(res.assignment.id) as { day_id: number; place_id: number };
    expect(assignmentRow.day_id).toBe(DAY_ID);
    expect(assignmentRow.place_id).toBe(res.promoted_id);
  });

  it("sets assignment_time when time opt is provided", async () => {
    const svc = await import("../../../src/services/collabStashService");
    const stashId = insertStashItem();

    const res: any = svc.promoteStashItem(TRIP_ID, stashId, USER_ID, "place", {
      dayId: DAY_ID,
      time: "14:30",
    });

    expect(res.assignment).toBeTruthy();
    const row = testDb
      .prepare("SELECT assignment_time FROM day_assignments WHERE id = ?")
      .get(res.assignment.id) as { assignment_time: string };
    expect(row.assignment_time).toBe("14:30");
  });

  it("works with the existing 4-argument call (no opts) and creates no assignment", async () => {
    const svc = await import("../../../src/services/collabStashService");
    const stashId = insertStashItem();

    const res: any = svc.promoteStashItem(TRIP_ID, stashId, USER_ID, "place");

    expect(res.error).toBeUndefined();
    expect(res.promoted_to).toBe("place");
    expect(res.promoted_id).toBeTypeOf("number");
    expect(res.assignment == null).toBe(true);

    const count = testDb
      .prepare("SELECT COUNT(*) as c FROM day_assignments")
      .get() as { c: number };
    expect(count.c).toBe(0);
  });

  it("returns invalid_day error and rolls back when dayId does not belong to the trip", async () => {
    const svc = await import("../../../src/services/collabStashService");
    const stashId = insertStashItem();

    const placesBefore = (
      testDb.prepare("SELECT COUNT(*) as c FROM places").get() as { c: number }
    ).c;

    const res: any = svc.promoteStashItem(TRIP_ID, stashId, USER_ID, "place", {
      dayId: OTHER_DAY_ID,
    });

    expect(res.error).toBe("invalid_day");

    const placesAfter = (
      testDb.prepare("SELECT COUNT(*) as c FROM places").get() as { c: number }
    ).c;
    expect(placesAfter).toBe(placesBefore);

    const stashRow = testDb
      .prepare(
        "SELECT status, promoted_id FROM collab_stash_items WHERE id = ?",
      )
      .get(stashId) as { status: string; promoted_id: number | null };
    expect(stashRow.status).toBe("open");
    expect(stashRow.promoted_id).toBeNull();
  });

  it("rolls back the place insert and stash UPDATE when createAssignment throws mid-transaction", async () => {
    const svc = await import("../../../src/services/collabStashService");
    const assignmentServiceModule = await import(
      "../../../src/services/assignmentService"
    );
    const stashId = insertStashItem();

    const placesBefore = (
      testDb.prepare("SELECT COUNT(*) as c FROM places").get() as { c: number }
    ).c;
    const assignmentsBefore = (
      testDb
        .prepare("SELECT COUNT(*) as c FROM day_assignments")
        .get() as { c: number }
    ).c;

    const createAssignmentMock = vi.mocked(
      assignmentServiceModule.createAssignment,
    );
    createAssignmentMock.mockImplementationOnce(() => {
      throw new Error("forced rollback");
    });

    try {
      expect(() =>
        svc.promoteStashItem(TRIP_ID, stashId, USER_ID, "place", {
          dayId: DAY_ID,
        }),
      ).toThrow(/forced rollback/);

      const placesAfter = (
        testDb.prepare("SELECT COUNT(*) as c FROM places").get() as {
          c: number;
        }
      ).c;
      expect(placesAfter).toBe(placesBefore);

      const assignmentsAfter = (
        testDb
          .prepare("SELECT COUNT(*) as c FROM day_assignments")
          .get() as { c: number }
      ).c;
      expect(assignmentsAfter).toBe(assignmentsBefore);

      const stashRow = testDb
        .prepare(
          "SELECT status, promoted_to, promoted_id FROM collab_stash_items WHERE id = ?",
        )
        .get(stashId) as {
        status: string;
        promoted_to: string | null;
        promoted_id: number | null;
      };
      expect(stashRow.status).toBe("open");
      expect(stashRow.promoted_to).toBeNull();
      expect(stashRow.promoted_id).toBeNull();
    } finally {
      createAssignmentMock.mockReset();
      const actual = await vi.importActual<
        typeof import("../../../src/services/assignmentService")
      >("../../../src/services/assignmentService");
      createAssignmentMock.mockImplementation(
        (...args: Parameters<typeof actual.createAssignment>) =>
          actual.createAssignment(...args),
      );
    }
  });

  it("re-promoting an already-promoted stash with new dayId reuses promoted_id and creates a new assignment", async () => {
    const svc = await import("../../../src/services/collabStashService");

    const stashId = insertStashItem();
    const first: any = svc.promoteStashItem(TRIP_ID, stashId, USER_ID, "place");
    expect(first.promoted_id).toBeTypeOf("number");
    const placeId = first.promoted_id as number;

    const placesBefore = (
      testDb.prepare("SELECT COUNT(*) as c FROM places").get() as { c: number }
    ).c;

    const second: any = svc.promoteStashItem(
      TRIP_ID,
      stashId,
      USER_ID,
      "place",
      { dayId: DAY_ID },
    );

    expect(second.error).toBeUndefined();
    expect(second.reused).toBe(true);
    expect(second.promoted_id).toBe(placeId);
    expect(second.assignment).toBeTruthy();
    expect(second.assignment.place_id).toBe(placeId);
    expect(second.assignment.day_id).toBe(DAY_ID);

    const placesAfter = (
      testDb.prepare("SELECT COUNT(*) as c FROM places").get() as { c: number }
    ).c;
    expect(placesAfter).toBe(placesBefore);

    const assignmentCount = (
      testDb
        .prepare("SELECT COUNT(*) as c FROM day_assignments WHERE place_id = ?")
        .get(placeId) as { c: number }
    ).c;
    expect(assignmentCount).toBe(1);
  });
});
