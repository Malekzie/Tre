# Trek 3.1.0 — Slice 6: Dashboard Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `3.1.0-beta.6` — new `dashboard` addon (admin-toggled) that mounts a customizable trip dashboard at `/trips/:id/dashboard`. Chat lives as a fixed-width sidebar (left/right/hidden); the rest is a column-snap grid via `react-grid-layout` with 4 preset tile sizes (1×1, 2×1, 1×2, 2×2). Edit mode shows "+" placeholders in empty cells. Catalog ships with 4 collab tiles (Notes, Polls, Stash, What's Next) wrapping the upgraded components from slices 1-5. Per-(user, trip) layout with global default + reset.

**Architecture:** New `user_dashboard_layouts` table stores per-(user, trip) JSON layouts; NULL trip_id row = user's global default. Server exposes 3 endpoints under `/api/users/me` (get effective, upsert, delete override) using a shared zod schema. Client uses `useDashboardLayout(tripId)` hook to fetch the effective layout; `<DashboardPanel>` composes a fixed chat sidebar + `<DashboardGrid>` (`react-grid-layout`) populated from a tile catalog registry. Each tile is a thin wrapper around an existing collab component, mounted inside `<TileBase>` chrome (header + size picker + remove button in edit mode).

**Tech Stack:** better-sqlite3, Express, zod (server dep), React 18 + Zustand, `react-grid-layout` ^1.4.x (new dep), Vitest + supertest (server), Vitest + @testing-library/react (client).

---

## File Structure

**Server — create:**
- `server/src/lib/dashboardLayoutSchema.ts` — zod schema, types, `DEFAULT_LAYOUT`, `TILE_KINDS`
- `server/src/services/dashboardLayoutService.ts` — get-effective + upsert + delete-override
- `server/src/routes/dashboardLayout.ts` — 3 REST endpoints

**Server — modify:**
- `server/src/db/migrations.ts` — append migration (table + indexes + `dashboard` addon seed)
- `server/src/app.ts` — mount the route under `/api/users/me`

**Server — test:**
- `server/tests/unit/lib/dashboardLayoutSchema.test.ts`
- `server/tests/unit/services/dashboardLayoutService.test.ts`
- `server/tests/integration/dashboardLayout.test.ts`

**Client — install:**
- `client/package.json` — add `react-grid-layout` ^1.4.x

**Client — create:**
- `client/src/types/dashboardLayout.ts` — type mirror + `DEFAULT_LAYOUT` + `TILE_KINDS`
- `client/src/hooks/useDashboardLayout.ts` — fetch + optimistic setter + reset
- `client/src/components/Dashboard/tiles/catalog.ts` — `TileSpec` registry + `getTileSpec(id)`
- `client/src/components/Dashboard/tiles/TileBase.tsx` — chrome wrapper (header + menu + remove)
- `client/src/components/Dashboard/tiles/TileNotes.tsx`
- `client/src/components/Dashboard/tiles/TilePolls.tsx`
- `client/src/components/Dashboard/tiles/TileStash.tsx`
- `client/src/components/Dashboard/tiles/TileWhatsNext.tsx`
- `client/src/components/Dashboard/DashboardChatSidebar.tsx`
- `client/src/components/Dashboard/DashboardEditToolbar.tsx`
- `client/src/components/Dashboard/DashboardGrid.tsx`
- `client/src/components/Dashboard/DashboardPanel.tsx`

**Client — modify:**
- `client/src/api/client.ts` — extend `userApi` with `getDashboardLayout`, `setDashboardLayout`, `resetDashboardLayout`
- (Trip layout / nav file) — register `dashboard` tab when addon enabled

**Client — test:**
- `client/src/hooks/useDashboardLayout.test.ts`
- `client/src/components/Dashboard/tiles/catalog.test.ts`
- `client/src/components/Dashboard/tiles/TileBase.test.tsx`
- `client/src/components/Dashboard/DashboardGrid.test.tsx`
- `client/src/components/Dashboard/DashboardPanel.test.tsx`

**Version bump:**
- `client/package.json`, `server/package.json` → `3.1.0-beta.6` (in the final task only)

---

## Task 1: Migration — `user_dashboard_layouts` + `dashboard` addon seed

**Files:**
- Modify: `server/src/db/migrations.ts` (append to `migrations` array)
- Test: `server/tests/integration/dashboardLayout.test.ts` (create — smoke check table + indexes + addon row)

- [ ] **Step 1: Append migration**

Open `server/src/db/migrations.ts`. Find the closing `];` of the `migrations` array. Append as the LAST entry:

```typescript
    () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS user_dashboard_layouts (
          user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          trip_id    INTEGER REFERENCES trips(id) ON DELETE CASCADE,
          layout     TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, trip_id)
        );
        CREATE INDEX IF NOT EXISTS idx_user_dashboard_user
          ON user_dashboard_layouts(user_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_user_dashboard_global
          ON user_dashboard_layouts(user_id) WHERE trip_id IS NULL;
      `);
      try {
        db.prepare(
          "INSERT OR IGNORE INTO addons (id, name, description, type, icon, enabled, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).run('dashboard', 'Dashboard',
              'Customizable trip homepage with chat sidebar + draggable tiles',
              'trip', 'LayoutGrid', 0, 1);
      } catch (err: any) { console.warn('[migrations] dashboard addon seed failed:', err); }
    },
```

- [ ] **Step 2: Smoke test**

Create `server/tests/integration/dashboardLayout.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest';

const { testDb } = vi.hoisted(() => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  return { testDb: db };
});

vi.mock('../../src/db/database', () => ({ db: testDb, canAccessTrip: () => true }));

describe('user_dashboard_layouts migration', () => {
  it('creates the table with expected columns', async () => {
    const { default: runMigrations } = await import('../../src/db/migrations');
    runMigrations(testDb);
    const cols = testDb.prepare("PRAGMA table_info('user_dashboard_layouts')").all() as Array<{ name: string }>;
    const names = cols.map(c => c.name).sort();
    expect(names).toEqual(['layout', 'trip_id', 'updated_at', 'user_id']);
  });

  it('creates both indexes', async () => {
    const idx = testDb.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='user_dashboard_layouts'").all() as Array<{ name: string }>;
    const names = idx.map(i => i.name);
    expect(names).toContain('idx_user_dashboard_user');
    expect(names).toContain('idx_user_dashboard_global');
  });

  it('seeds the dashboard addon row (disabled by default)', async () => {
    const row = testDb.prepare("SELECT id, type, enabled FROM addons WHERE id = 'dashboard'").get() as { id: string; type: string; enabled: number } | undefined;
    expect(row).toBeDefined();
    expect(row?.type).toBe('trip');
    expect(row?.enabled).toBe(0);
  });
});
```

- [ ] **Step 3: Run**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/integration/dashboardLayout.test.ts`
Expected: 3 passed.

- [ ] **Step 4: Commit**

```
git add H:/Personal/Tre/server/src/db/migrations.ts H:/Personal/Tre/server/tests/integration/dashboardLayout.test.ts
git commit -m "feat(dashboard): add user_dashboard_layouts table + addon seed"
```

---

## Task 2: Shared zod layout schema

**Files:**
- Create: `server/src/lib/dashboardLayoutSchema.ts`
- Test: `server/tests/unit/lib/dashboardLayoutSchema.test.ts`

- [ ] **Step 1: Failing test**

Create `server/tests/unit/lib/dashboardLayoutSchema.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { dashboardLayoutSchema, DEFAULT_LAYOUT, TILE_KINDS } from '../../../src/lib/dashboardLayoutSchema';

describe('dashboardLayoutSchema', () => {
  it('default layout passes validation', () => {
    expect(dashboardLayoutSchema.safeParse(DEFAULT_LAYOUT).success).toBe(true);
  });

  it('TILE_KINDS includes the 11 expected tile ids', () => {
    expect(TILE_KINDS.slice().sort()).toEqual([
      'budgetGlance','cover','daySummary','journeyEntries','notes','polls','presence','stash','todos','weather','whatsnext',
    ]);
  });

  it('rejects unknown chatSide', () => {
    expect(dashboardLayoutSchema.safeParse({ ...DEFAULT_LAYOUT, chatSide: 'top' }).success).toBe(false);
  });

  it('rejects unknown tile id', () => {
    expect(dashboardLayoutSchema.safeParse({
      chatSide: 'left',
      tiles: [{ id: 'bogus', x: 0, y: 0, w: 1, h: 1 }],
    }).success).toBe(false);
  });

  it('rejects out-of-range x', () => {
    expect(dashboardLayoutSchema.safeParse({
      chatSide: 'left',
      tiles: [{ id: 'notes', x: 5, y: 0, w: 1, h: 1 }],
    }).success).toBe(false);
  });

  it('rejects w other than 1 or 2', () => {
    expect(dashboardLayoutSchema.safeParse({
      chatSide: 'left',
      tiles: [{ id: 'notes', x: 0, y: 0, w: 3, h: 1 }],
    }).success).toBe(false);
  });

  it('rejects more than 20 tiles', () => {
    const tiles = Array.from({ length: 21 }, (_, i) => ({ id: 'notes' as const, x: 0, y: i, w: 1, h: 1 }));
    expect(dashboardLayoutSchema.safeParse({ chatSide: 'left', tiles }).success).toBe(false);
  });
});
```

- [ ] **Step 2: Confirm fails**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/unit/lib/dashboardLayoutSchema.test.ts`
Expected: fails on missing module.

- [ ] **Step 3: Implement schema**

Create `server/src/lib/dashboardLayoutSchema.ts`:

```typescript
import { z } from 'zod';

export const TILE_KINDS = [
  'notes', 'polls', 'stash', 'whatsnext',
  'weather', 'daySummary', 'todos', 'budgetGlance',
  'cover', 'presence', 'journeyEntries',
] as const;
export type TileKind = typeof TILE_KINDS[number];

export const tilePlacementSchema = z.object({
  id: z.enum(TILE_KINDS),
  x: z.number().int().min(0).max(3),
  y: z.number().int().min(0).max(20),
  w: z.union([z.literal(1), z.literal(2)]),
  h: z.union([z.literal(1), z.literal(2)]),
});

export const dashboardLayoutSchema = z.object({
  chatSide: z.enum(['left', 'right', 'hidden']),
  tiles: z.array(tilePlacementSchema).max(20),
});

export type TilePlacement = z.infer<typeof tilePlacementSchema>;
export type DashboardLayout = z.infer<typeof dashboardLayoutSchema>;

// Slice 6 ships this default. Slice 7 adds daySummary.
export const DEFAULT_LAYOUT: DashboardLayout = {
  chatSide: 'left',
  tiles: [
    { id: 'notes', x: 0, y: 0, w: 2, h: 1 },
    { id: 'polls', x: 2, y: 0, w: 1, h: 1 },
    { id: 'stash', x: 0, y: 1, w: 1, h: 1 },
  ],
};
```

If `tests/unit/lib/` directory doesn't exist, create it.

- [ ] **Step 4: Confirm pass**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/unit/lib/dashboardLayoutSchema.test.ts`
Expected: 7 pass.

- [ ] **Step 5: Commit**

```
git add H:/Personal/Tre/server/src/lib/dashboardLayoutSchema.ts H:/Personal/Tre/server/tests/unit/lib/dashboardLayoutSchema.test.ts
git commit -m "feat(dashboard): add layout zod schema + DEFAULT_LAYOUT"
```

---

## Task 3: `dashboardLayoutService` — get-effective + upsert + delete

**Files:**
- Create: `server/src/services/dashboardLayoutService.ts`
- Test: `server/tests/unit/services/dashboardLayoutService.test.ts`

- [ ] **Step 1: Failing test**

Create `server/tests/unit/services/dashboardLayoutService.test.ts`:

```typescript
import { describe, it, expect, vi, beforeAll } from 'vitest';

const { testDb } = vi.hoisted(() => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  return { testDb: db };
});

vi.mock('../../../src/db/database', () => ({ db: testDb, canAccessTrip: () => true }));

describe('dashboardLayoutService', () => {
  beforeAll(async () => {
    const { default: runMigrations } = await import('../../../src/db/migrations');
    runMigrations(testDb);
    testDb.exec(`
      INSERT OR IGNORE INTO users (id, username, email, password_hash, role) VALUES (1, 'alice', 'a@x', 'h', 'user');
      INSERT OR IGNORE INTO users (id, username, email, password_hash, role) VALUES (2, 'bob', 'b@x', 'h', 'user');
      INSERT OR IGNORE INTO trips (id, user_id, name, start_date, end_date) VALUES (1, 1, 'Trip A', '2026-06-01', '2026-06-02');
      INSERT OR IGNORE INTO trips (id, user_id, name, start_date, end_date) VALUES (2, 1, 'Trip B', '2026-06-10', '2026-06-12');
    `);
  });

  it('returns DEFAULT_LAYOUT for fresh user with no rows', async () => {
    const svc = await import('../../../src/services/dashboardLayoutService');
    const { DEFAULT_LAYOUT } = await import('../../../src/lib/dashboardLayoutSchema');
    expect(svc.getEffectiveLayout(2, 1)).toEqual(DEFAULT_LAYOUT);
  });

  it('upsertLayout (no tripId) saves a global default and getEffective returns it for any trip without override', async () => {
    const svc = await import('../../../src/services/dashboardLayoutService');
    const custom = { chatSide: 'right' as const, tiles: [{ id: 'notes' as const, x: 0, y: 0, w: 1, h: 1 }] };
    svc.upsertLayout(1, null, custom);
    expect(svc.getEffectiveLayout(1, 1)).toEqual(custom);
    expect(svc.getEffectiveLayout(1, 2)).toEqual(custom);
  });

  it('upsertLayout with tripId saves a trip override that wins over the global default', async () => {
    const svc = await import('../../../src/services/dashboardLayoutService');
    const tripOverride = { chatSide: 'hidden' as const, tiles: [{ id: 'polls' as const, x: 0, y: 0, w: 2, h: 1 }] };
    svc.upsertLayout(1, 1, tripOverride);
    expect(svc.getEffectiveLayout(1, 1)).toEqual(tripOverride);
    // trip 2 has no override → falls back to global default
    expect(svc.getEffectiveLayout(1, 2).chatSide).toBe('right');
  });

  it('deleteOverride removes only the trip row; global default stays', async () => {
    const svc = await import('../../../src/services/dashboardLayoutService');
    svc.deleteOverride(1, 1);
    expect(svc.getEffectiveLayout(1, 1).chatSide).toBe('right'); // back to global default
    const globalRow = testDb.prepare('SELECT layout FROM user_dashboard_layouts WHERE user_id = ? AND trip_id IS NULL').get(1);
    expect(globalRow).toBeDefined();
  });

  it('upsertLayout is idempotent (replaces by primary key)', async () => {
    const svc = await import('../../../src/services/dashboardLayoutService');
    svc.upsertLayout(1, 2, { chatSide: 'left', tiles: [] });
    svc.upsertLayout(1, 2, { chatSide: 'right', tiles: [] });
    expect(svc.getEffectiveLayout(1, 2).chatSide).toBe('right');
    const count = testDb.prepare('SELECT COUNT(*) AS n FROM user_dashboard_layouts WHERE user_id = ? AND trip_id = ?').get(1, 2) as { n: number };
    expect(count.n).toBe(1);
  });
});
```

- [ ] **Step 2: Confirm fails**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/unit/services/dashboardLayoutService.test.ts`
Expected: fails on missing module.

- [ ] **Step 3: Implement service**

Create `server/src/services/dashboardLayoutService.ts`:

```typescript
import { db } from '../db/database';
import {
  dashboardLayoutSchema,
  DEFAULT_LAYOUT,
  type DashboardLayout,
} from '../lib/dashboardLayoutSchema';

function readRow(userId: number, tripId: number | null): DashboardLayout | null {
  const row = (tripId === null
    ? db.prepare('SELECT layout FROM user_dashboard_layouts WHERE user_id = ? AND trip_id IS NULL').get(userId)
    : db.prepare('SELECT layout FROM user_dashboard_layouts WHERE user_id = ? AND trip_id = ?').get(userId, tripId)
  ) as { layout: string } | undefined;
  if (!row?.layout) return null;
  try {
    const parsed = dashboardLayoutSchema.safeParse(JSON.parse(row.layout));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function getEffectiveLayout(userId: number, tripId: number): DashboardLayout {
  return readRow(userId, tripId)
    ?? readRow(userId, null)
    ?? DEFAULT_LAYOUT;
}

export function getGlobalDefault(userId: number): DashboardLayout {
  return readRow(userId, null) ?? DEFAULT_LAYOUT;
}

export function upsertLayout(userId: number, tripId: number | null, layout: DashboardLayout): void {
  const json = JSON.stringify(layout);
  const now = Date.now();
  if (tripId === null) {
    // Global default: must use partial-unique-index conflict handling.
    // Try update first; insert if no row.
    const updated = db.prepare(
      'UPDATE user_dashboard_layouts SET layout = ?, updated_at = ? WHERE user_id = ? AND trip_id IS NULL'
    ).run(json, now, userId);
    if (updated.changes === 0) {
      db.prepare(
        'INSERT INTO user_dashboard_layouts (user_id, trip_id, layout, updated_at) VALUES (?, NULL, ?, ?)'
      ).run(userId, json, now);
    }
    return;
  }
  db.prepare(
    `INSERT INTO user_dashboard_layouts (user_id, trip_id, layout, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, trip_id) DO UPDATE SET layout = excluded.layout, updated_at = excluded.updated_at`
  ).run(userId, tripId, json, now);
}

export function deleteOverride(userId: number, tripId: number): void {
  db.prepare('DELETE FROM user_dashboard_layouts WHERE user_id = ? AND trip_id = ?').run(userId, tripId);
}
```

- [ ] **Step 4: Confirm pass**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/unit/services/dashboardLayoutService.test.ts`
Expected: 5 pass.

- [ ] **Step 5: Commit**

```
git add H:/Personal/Tre/server/src/services/dashboardLayoutService.ts H:/Personal/Tre/server/tests/unit/services/dashboardLayoutService.test.ts
git commit -m "feat(dashboard): add layout service (get-effective + upsert + delete)"
```

---

## Task 4: REST routes — GET / PUT / DELETE dashboard-layout

**Files:**
- Create: `server/src/routes/dashboardLayout.ts`
- Modify: `server/src/app.ts`
- Test: `server/tests/integration/dashboardLayout.test.ts` (extend with route tests)

- [ ] **Step 1: Append failing route tests**

Append to `server/tests/integration/dashboardLayout.test.ts`. Merge the new `dbMock` into the existing `vi.hoisted` block (vitest only allows one hoisted block per file). Use cookie name `trek_session` and add `pv: 0` to the JWT payload (matches the proven 3.0.16 test pattern).

Test cases to add:
- GET without tripId returns DEFAULT_LAYOUT for fresh user.
- GET with tripId=1 returns DEFAULT_LAYOUT for fresh user.
- GET without auth returns 401.
- PUT with body `{ layout }` (no tripId) saves global default and round-trips.
- PUT with body `{ layout, tripId: 1 }` saves trip override that wins over global default.
- PUT with invalid layout (chatSide=top) returns 400 with body.error="Invalid layout".
- DELETE with `?tripId=1` returns 204; subsequent GET with tripId=1 returns the global default.
- DELETE without tripId returns 400.

The full test code template lives below — copy it verbatim, adjusting the existing hoisted block as needed.

```typescript
import request from 'supertest';
import type { Application } from 'express';
import jwt from 'jsonwebtoken';

const { dbMock } = vi.hoisted(() => ({
  dbMock: {
    db: testDb,
    closeDb: () => {},
    reinitialize: () => {},
    canAccessTrip: () => ({ id: 1, user_id: 1 }),
    isOwner: () => true,
  },
}));

vi.mock('../../src/db/database', () => dbMock);
vi.mock('../../src/config', () => ({
  JWT_SECRET: 'test-jwt-secret-for-trek-testing-only',
  ENCRYPTION_KEY: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6a7b8c9d0e1f2a3b4c5d6a7b8c9d0e1f2',
  updateJwtSecret: () => {},
}));

let app: Application;
let token: string;

beforeAll(async () => {
  const { default: runMigrations } = await import('../../src/db/migrations');
  runMigrations(testDb);
  testDb.exec("INSERT OR IGNORE INTO users (id, username, email, password_hash, role) VALUES (1, 'alice', 'a@x', 'h', 'user');");
  testDb.exec("INSERT OR IGNORE INTO trips (id, user_id, name, start_date, end_date) VALUES (1, 1, 'T', '2026-06-01', '2026-06-02');");
  const { default: createApp } = await import('../../src/app');
  app = createApp();
  token = jwt.sign({ id: 1, username: 'alice', role: 'user', pv: 0 }, 'test-jwt-secret-for-trek-testing-only');
});

describe('GET /api/users/me/dashboard-layout', () => {
  it('returns DEFAULT_LAYOUT for fresh user without tripId', async () => {
    const res = await request(app).get('/api/users/me/dashboard-layout').set('Cookie', 'trek_session=' + token);
    expect(res.status).toBe(200);
    expect(res.body.chatSide).toBe('left');
  });

  it('returns DEFAULT_LAYOUT for fresh user with tripId', async () => {
    const res = await request(app).get('/api/users/me/dashboard-layout?tripId=1').set('Cookie', 'trek_session=' + token);
    expect(res.status).toBe(200);
    expect(res.body.chatSide).toBe('left');
  });

  it('returns 401 without auth', async () => {
    const res = await request(app).get('/api/users/me/dashboard-layout');
    expect(res.status).toBe(401);
  });
});

describe('PUT /api/users/me/dashboard-layout', () => {
  it('persists global default and round-trips', async () => {
    const layout = { chatSide: 'right' as const, tiles: [{ id: 'notes' as const, x: 0, y: 0, w: 1, h: 1 }] };
    const put = await request(app).put('/api/users/me/dashboard-layout').set('Cookie', 'trek_session=' + token).send({ layout });
    expect(put.status).toBe(200);
    expect(put.body).toEqual(layout);
    const get = await request(app).get('/api/users/me/dashboard-layout').set('Cookie', 'trek_session=' + token);
    expect(get.body).toEqual(layout);
  });

  it('persists trip override that wins over global default', async () => {
    const tripLayout = { chatSide: 'hidden' as const, tiles: [{ id: 'polls' as const, x: 0, y: 0, w: 2, h: 1 }] };
    const put = await request(app).put('/api/users/me/dashboard-layout').set('Cookie', 'trek_session=' + token).send({ layout: tripLayout, tripId: 1 });
    expect(put.status).toBe(200);
    const get = await request(app).get('/api/users/me/dashboard-layout?tripId=1').set('Cookie', 'trek_session=' + token);
    expect(get.body).toEqual(tripLayout);
  });

  it('rejects invalid layout with 400', async () => {
    const res = await request(app).put('/api/users/me/dashboard-layout').set('Cookie', 'trek_session=' + token).send({ layout: { chatSide: 'top', tiles: [] } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid layout');
  });
});

describe('DELETE /api/users/me/dashboard-layout', () => {
  it('removes the trip override; global default remains', async () => {
    const res = await request(app).delete('/api/users/me/dashboard-layout?tripId=1').set('Cookie', 'trek_session=' + token);
    expect(res.status).toBe(204);
    const get = await request(app).get('/api/users/me/dashboard-layout?tripId=1').set('Cookie', 'trek_session=' + token);
    expect(get.body.chatSide).toBe('right');
  });

  it('rejects DELETE without tripId with 400', async () => {
    const res = await request(app).delete('/api/users/me/dashboard-layout').set('Cookie', 'trek_session=' + token);
    expect(res.status).toBe(400);
  });
});
```

- [ ] **Step 2: Confirm fails**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/integration/dashboardLayout.test.ts`
Expected: route tests fail with 404.

- [ ] **Step 3: Create router**

Create `server/src/routes/dashboardLayout.ts`:

```typescript
import express, { Request, Response } from 'express';
import { authenticate } from '../middleware/auth';
import { AuthRequest } from '../types';
import {
  getEffectiveLayout,
  getGlobalDefault,
  upsertLayout,
  deleteOverride,
} from '../services/dashboardLayoutService';
import { dashboardLayoutSchema } from '../lib/dashboardLayoutSchema';

const router = express.Router();

router.get('/dashboard-layout', authenticate, (req: Request, res: Response) => {
  const authReq = req as AuthRequest;
  const tripIdRaw = req.query.tripId;
  if (typeof tripIdRaw === 'string' && tripIdRaw.length > 0) {
    const tripId = Number(tripIdRaw);
    if (!Number.isInteger(tripId)) return res.status(400).json({ error: 'Invalid tripId' });
    return res.json(getEffectiveLayout(authReq.user.id, tripId));
  }
  res.json(getGlobalDefault(authReq.user.id));
});

router.put('/dashboard-layout', authenticate, (req: Request, res: Response) => {
  const authReq = req as AuthRequest;
  const body = req.body ?? {};
  const layout = body.layout;
  const tripId = body.tripId;
  const parsed = dashboardLayoutSchema.safeParse(layout);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid layout', details: parsed.error.format() });
  let tripIdOrNull: number | null = null;
  if (tripId !== undefined && tripId !== null) {
    const n = Number(tripId);
    if (!Number.isInteger(n)) return res.status(400).json({ error: 'Invalid tripId' });
    tripIdOrNull = n;
  }
  upsertLayout(authReq.user.id, tripIdOrNull, parsed.data);
  res.json(parsed.data);
});

router.delete('/dashboard-layout', authenticate, (req: Request, res: Response) => {
  const authReq = req as AuthRequest;
  const tripIdRaw = req.query.tripId;
  if (typeof tripIdRaw !== 'string' || tripIdRaw.length === 0) {
    return res.status(400).json({ error: 'tripId required' });
  }
  const tripId = Number(tripIdRaw);
  if (!Number.isInteger(tripId)) return res.status(400).json({ error: 'Invalid tripId' });
  deleteOverride(authReq.user.id, tripId);
  res.status(204).end();
});

export default router;
```

- [ ] **Step 4: Mount in app.ts**

Edit `server/src/app.ts`. Find `import collabRoutes from './routes/collab';`. Add directly below:

```typescript
import dashboardLayoutRoutes from './routes/dashboardLayout';
```

Find `app.use('/api/auth/oidc', oidcRoutes);`. Add directly below:

```typescript
app.use('/api/users/me', dashboardLayoutRoutes);
```

(If a `userPrefs` router was also mounted at `/api/users/me`, both can coexist — paths don't collide.)

- [ ] **Step 5: Confirm pass**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/integration/dashboardLayout.test.ts`
Expected: all tests pass.

- [ ] **Step 6: Commit**

```
git add H:/Personal/Tre/server/src/routes/dashboardLayout.ts H:/Personal/Tre/server/src/app.ts H:/Personal/Tre/server/tests/integration/dashboardLayout.test.ts
git commit -m "feat(dashboard): GET/PUT/DELETE dashboard-layout endpoints"
```

---

## Task 5: Client types mirror + userApi extension

**Files:**
- Create: `client/src/types/dashboardLayout.ts`
- Modify: `client/src/api/client.ts` — extend `userApi`

- [ ] **Step 1: Create client schema mirror**

Create `client/src/types/dashboardLayout.ts`:

```typescript
export const TILE_KINDS = [
  'notes', 'polls', 'stash', 'whatsnext',
  'weather', 'daySummary', 'todos', 'budgetGlance',
  'cover', 'presence', 'journeyEntries',
] as const
export type TileKind = typeof TILE_KINDS[number]

export interface TilePlacement {
  id: TileKind
  x: number
  y: number
  w: 1 | 2
  h: 1 | 2
}

export interface DashboardLayout {
  chatSide: 'left' | 'right' | 'hidden'
  tiles: TilePlacement[]
}

export const DEFAULT_LAYOUT: DashboardLayout = {
  chatSide: 'left',
  tiles: [
    { id: 'notes', x: 0, y: 0, w: 2, h: 1 },
    { id: 'polls', x: 2, y: 0, w: 1, h: 1 },
    { id: 'stash', x: 0, y: 1, w: 1, h: 1 },
  ],
}

export function isValidLayout(v: unknown): v is DashboardLayout {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  if (o.chatSide !== 'left' && o.chatSide !== 'right' && o.chatSide !== 'hidden') return false
  if (!Array.isArray(o.tiles) || o.tiles.length > 20) return false
  return o.tiles.every(t => {
    if (!t || typeof t !== 'object') return false
    const tile = t as Record<string, unknown>
    return (TILE_KINDS as readonly string[]).includes(tile.id as string)
        && Number.isInteger(tile.x) && (tile.x as number) >= 0 && (tile.x as number) <= 3
        && Number.isInteger(tile.y) && (tile.y as number) >= 0
        && (tile.w === 1 || tile.w === 2)
        && (tile.h === 1 || tile.h === 2)
  })
}
```

- [ ] **Step 2: Extend `userApi` in `client/src/api/client.ts`**

Open `client/src/api/client.ts`. At the top of the file, add the type-only import alongside existing imports:

```typescript
import type { DashboardLayout } from '../types/dashboardLayout'
```

Find the existing `export const userApi = {` block. Insert these methods inside the object (before its closing `}`):

```typescript
  getDashboardLayout: (tripId?: number | string) => {
    const url = tripId !== undefined && tripId !== null
      ? `/users/me/dashboard-layout?tripId=${tripId}`
      : '/users/me/dashboard-layout'
    return apiClient.get(url).then(r => r.data as DashboardLayout)
  },
  setDashboardLayout: (layout: DashboardLayout, tripId?: number | string) => {
    const body: { layout: DashboardLayout; tripId?: number | string } = { layout }
    if (tripId !== undefined && tripId !== null) body.tripId = tripId
    return apiClient.put('/users/me/dashboard-layout', body).then(r => r.data as DashboardLayout)
  },
  resetDashboardLayout: (tripId: number | string) =>
    apiClient.delete(`/users/me/dashboard-layout?tripId=${tripId}`).then(() => undefined),
```

If `userApi` doesn't yet exist in `client.ts` (depending on what landed in earlier slices), declare it above the `collabApi` block.

- [ ] **Step 3: Type-check**

Run: `cd H:/Personal/Tre/client && npx tsc --noEmit`
Expected: 0 new errors.

- [ ] **Step 4: Commit**

```
git add H:/Personal/Tre/client/src/types/dashboardLayout.ts H:/Personal/Tre/client/src/api/client.ts
git commit -m "feat(dashboard): client types + userApi for dashboard-layout"
```

---

## Task 6: `useDashboardLayout` hook

**Files:**
- Create: `client/src/hooks/useDashboardLayout.ts`
- Test: `client/src/hooks/useDashboardLayout.test.ts`

- [ ] **Step 1: Failing test**

Create `client/src/hooks/useDashboardLayout.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { DEFAULT_LAYOUT } from '../types/dashboardLayout';

const getDashboardLayout = vi.fn();
const setDashboardLayout = vi.fn();
const resetDashboardLayout = vi.fn();

vi.mock('../api/client', () => ({
  userApi: {
    getDashboardLayout: (...a: unknown[]) => getDashboardLayout(...a),
    setDashboardLayout: (...a: unknown[]) => setDashboardLayout(...a),
    resetDashboardLayout: (...a: unknown[]) => resetDashboardLayout(...a),
  },
}));

vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));

import { useDashboardLayout } from './useDashboardLayout';

describe('useDashboardLayout', () => {
  beforeEach(() => {
    getDashboardLayout.mockReset();
    setDashboardLayout.mockReset();
    resetDashboardLayout.mockReset();
  });

  it('initial state is DEFAULT_LAYOUT before fetch resolves', async () => {
    getDashboardLayout.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useDashboardLayout(1));
    expect(result.current.layout).toEqual(DEFAULT_LAYOUT);
  });

  it('fetches with tripId and updates state on resolve', async () => {
    const fetched = { chatSide: 'right' as const, tiles: [{ id: 'notes' as const, x: 0, y: 0, w: 1, h: 1 }] };
    getDashboardLayout.mockResolvedValue(fetched);
    const { result } = renderHook(() => useDashboardLayout(1));
    await waitFor(() => expect(result.current.layout.chatSide).toBe('right'));
    expect(getDashboardLayout).toHaveBeenCalledWith(1);
  });

  it('setLayout (trip override) updates optimistically and PUTs with tripId', async () => {
    getDashboardLayout.mockResolvedValue(DEFAULT_LAYOUT);
    setDashboardLayout.mockImplementation(async (l) => l);
    const { result } = renderHook(() => useDashboardLayout(1));
    await waitFor(() => expect(result.current.layout).toEqual(DEFAULT_LAYOUT));
    const next = { ...DEFAULT_LAYOUT, chatSide: 'hidden' as const };
    await act(async () => { await result.current.setLayout(next); });
    expect(result.current.layout).toEqual(next);
    expect(setDashboardLayout).toHaveBeenCalledWith(next, 1);
  });

  it('saveAsGlobalDefault PUTs without tripId', async () => {
    getDashboardLayout.mockResolvedValue(DEFAULT_LAYOUT);
    setDashboardLayout.mockImplementation(async (l) => l);
    const { result } = renderHook(() => useDashboardLayout(1));
    await waitFor(() => expect(result.current.layout).toEqual(DEFAULT_LAYOUT));
    await act(async () => { await result.current.saveAsGlobalDefault(); });
    expect(setDashboardLayout).toHaveBeenCalledWith(DEFAULT_LAYOUT, undefined);
  });

  it('reset DELETEs the trip override and refetches', async () => {
    const initial = { chatSide: 'hidden' as const, tiles: [] };
    const afterReset = { chatSide: 'left' as const, tiles: [] };
    getDashboardLayout.mockResolvedValueOnce(initial).mockResolvedValueOnce(afterReset);
    resetDashboardLayout.mockResolvedValue(undefined);
    const { result } = renderHook(() => useDashboardLayout(1));
    await waitFor(() => expect(result.current.layout).toEqual(initial));
    await act(async () => { await result.current.reset(); });
    expect(resetDashboardLayout).toHaveBeenCalledWith(1);
    await waitFor(() => expect(result.current.layout).toEqual(afterReset));
  });

  it('rolls back on PUT failure', async () => {
    getDashboardLayout.mockResolvedValue(DEFAULT_LAYOUT);
    setDashboardLayout.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useDashboardLayout(1));
    await waitFor(() => expect(result.current.layout).toEqual(DEFAULT_LAYOUT));
    const next = { ...DEFAULT_LAYOUT, chatSide: 'right' as const };
    await act(async () => { await result.current.setLayout(next).catch(() => {}); });
    expect(result.current.layout).toEqual(DEFAULT_LAYOUT);
  });
});
```

- [ ] **Step 2: Confirm fails**

Run: `cd H:/Personal/Tre/client && npx vitest run src/hooks/useDashboardLayout.test.ts`
Expected: fails on missing module.

- [ ] **Step 3: Implement hook**

Create `client/src/hooks/useDashboardLayout.ts`:

```typescript
import { useCallback, useEffect, useState } from 'react'
import { userApi } from '../api/client'
import { useToast } from '../components/shared/Toast'
import { DEFAULT_LAYOUT, type DashboardLayout } from '../types/dashboardLayout'

export function useDashboardLayout(tripId: number | string) {
  const [layout, setLayoutState] = useState<DashboardLayout>(DEFAULT_LAYOUT)
  const toast = useToast()

  const fetchLayout = useCallback(async () => {
    try {
      const l = await userApi.getDashboardLayout(tripId)
      setLayoutState(l)
    } catch {
      // silent: keep current state
    }
  }, [tripId])

  useEffect(() => {
    let cancelled = false
    userApi.getDashboardLayout(tripId)
      .then(l => { if (!cancelled) setLayoutState(l) })
      .catch(() => { /* silent */ })
    return () => { cancelled = true }
  }, [tripId])

  const setLayout = useCallback(async (next: DashboardLayout) => {
    const prev = layout
    setLayoutState(next)
    try {
      const saved = await userApi.setDashboardLayout(next, tripId)
      setLayoutState(saved)
    } catch {
      setLayoutState(prev)
      toast.error('Could not save layout')
    }
  }, [layout, tripId, toast])

  const saveAsGlobalDefault = useCallback(async () => {
    try {
      await userApi.setDashboardLayout(layout, undefined)
      toast.success('Saved as your default')
    } catch {
      toast.error('Could not save default')
    }
  }, [layout, toast])

  const reset = useCallback(async () => {
    try {
      await userApi.resetDashboardLayout(tripId)
      await fetchLayout()
    } catch {
      toast.error('Could not reset layout')
    }
  }, [tripId, fetchLayout, toast])

  return { layout, setLayout, saveAsGlobalDefault, reset }
}
```

- [ ] **Step 4: Confirm pass**

Run: `cd H:/Personal/Tre/client && npx vitest run src/hooks/useDashboardLayout.test.ts`
Expected: 6 pass.

- [ ] **Step 5: Commit**

```
git add H:/Personal/Tre/client/src/hooks/useDashboardLayout.ts H:/Personal/Tre/client/src/hooks/useDashboardLayout.test.ts
git commit -m "feat(dashboard): useDashboardLayout hook (fetch + optimistic + reset)"
```

---

## Task 7: Install `react-grid-layout`

**Files:**
- Modify: `client/package.json` (add dep)

- [ ] **Step 1: Install**

Run: `cd H:/Personal/Tre/client && npm install react-grid-layout@^1.4.4 && npm install --save-dev @types/react-grid-layout@^1.3.5`
Expected: package.json gets two new entries; package-lock.json updates.

- [ ] **Step 2: Verify imports resolve**

Run: `cd H:/Personal/Tre/client && node -e "require('react-grid-layout'); console.log('ok')"`
Expected: prints `ok`.

- [ ] **Step 3: Commit**

```
git add H:/Personal/Tre/client/package.json H:/Personal/Tre/client/package-lock.json
git commit -m "chore(dashboard): add react-grid-layout dependency"
```

---

## Task 8: Tile catalog + `TileBase` chrome

**Files:**
- Create: `client/src/components/Dashboard/tiles/catalog.ts`
- Create: `client/src/components/Dashboard/tiles/TileBase.tsx`
- Test: `client/src/components/Dashboard/tiles/catalog.test.ts`
- Test: `client/src/components/Dashboard/tiles/TileBase.test.tsx`

- [ ] **Step 1: Failing test for catalog**

Create `client/src/components/Dashboard/tiles/catalog.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { CATALOG, getTileSpec } from './catalog';

describe('tile catalog', () => {
  it('contains the 4 Slice-6 tiles', () => {
    const ids = CATALOG.map(s => s.id).sort();
    expect(ids).toEqual(['notes', 'polls', 'stash', 'whatsnext']);
  });

  it('getTileSpec returns the spec by id', () => {
    expect(getTileSpec('notes')?.label).toBe('Notes');
    expect(getTileSpec('whatsnext')?.label).toContain('Next');
  });

  it('getTileSpec returns undefined for unknown id', () => {
    expect(getTileSpec('weather' as never)).toBeUndefined();
  });

  it('every spec has at least one allowed size and a Component', () => {
    for (const spec of CATALOG) {
      expect(spec.allowedSizes.length).toBeGreaterThan(0);
      expect(spec.Component).toBeDefined();
    }
  });
});
```

- [ ] **Step 2: Failing test for TileBase**

Create `client/src/components/Dashboard/tiles/TileBase.test.tsx`:

```typescript
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import TileBase from './TileBase';

describe('TileBase', () => {
  const baseProps = {
    title: 'Notes',
    isEditing: false,
    onRemove: vi.fn(),
    onResize: vi.fn(),
    currentSize: { w: 1 as const, h: 1 as const },
    allowedSizes: [{ w: 1 as const, h: 1 as const }, { w: 2 as const, h: 1 as const }],
    children: <div data-testid="tile-content">content</div>,
  };

  it('renders title and children', () => {
    render(<TileBase {...baseProps} />);
    expect(screen.getByText('Notes')).toBeInTheDocument();
    expect(screen.getByTestId('tile-content')).toBeInTheDocument();
  });

  it('shows menu button only in edit mode', () => {
    const { rerender } = render(<TileBase {...baseProps} isEditing={false} />);
    expect(screen.queryByTestId('tile-menu-button')).toBeNull();
    rerender(<TileBase {...baseProps} isEditing={true} />);
    expect(screen.getByTestId('tile-menu-button')).toBeInTheDocument();
  });

  it('clicking remove fires onRemove', () => {
    const onRemove = vi.fn();
    render(<TileBase {...baseProps} isEditing={true} onRemove={onRemove} />);
    fireEvent.click(screen.getByTestId('tile-menu-button'));
    fireEvent.click(screen.getByTestId('tile-menu-remove'));
    expect(onRemove).toHaveBeenCalled();
  });

  it('size picker offers only allowed sizes', () => {
    render(<TileBase {...baseProps} isEditing={true} />);
    fireEvent.click(screen.getByTestId('tile-menu-button'));
    expect(screen.getByTestId('tile-size-1x1')).toBeInTheDocument();
    expect(screen.getByTestId('tile-size-2x1')).toBeInTheDocument();
    expect(screen.queryByTestId('tile-size-1x2')).toBeNull();
    expect(screen.queryByTestId('tile-size-2x2')).toBeNull();
  });

  it('clicking size button fires onResize', () => {
    const onResize = vi.fn();
    render(<TileBase {...baseProps} isEditing={true} onResize={onResize} />);
    fireEvent.click(screen.getByTestId('tile-menu-button'));
    fireEvent.click(screen.getByTestId('tile-size-2x1'));
    expect(onResize).toHaveBeenCalledWith({ w: 2, h: 1 });
  });
});
```

- [ ] **Step 3: Confirm fails**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Dashboard/tiles/`
Expected: both tests fail on missing modules.

- [ ] **Step 4: Implement TileBase**

Create `client/src/components/Dashboard/tiles/TileBase.tsx`:

```tsx
import { useState, useRef, useEffect } from 'react'
import { MoreHorizontal, X } from 'lucide-react'
import type { TileSize } from './catalog'

interface TileBaseProps {
  title: string
  isEditing: boolean
  onRemove: () => void
  onResize: (size: TileSize) => void
  currentSize: TileSize
  allowedSizes: TileSize[]
  children: React.ReactNode
}

export default function TileBase({ title, isEditing, onRemove, onResize, currentSize, allowedSizes, children }: TileBaseProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [menuOpen])

  const headerStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    padding: '4px 10px', height: 28, borderBottom: '1px solid var(--border-faint)',
    fontSize: 12, fontWeight: 600, color: 'var(--text-muted)',
    background: 'var(--bg-card)', position: 'relative',
  }
  const buttonStyle: React.CSSProperties = {
    background: 'transparent', border: 'none', padding: '2px 6px', cursor: 'pointer',
    color: 'inherit', borderRadius: 4, display: 'flex', alignItems: 'center',
  }
  const dropdownStyle: React.CSSProperties = {
    position: 'absolute', top: 28, right: 6, minWidth: 160,
    background: 'var(--bg-elevated, #1f1f1f)', border: '1px solid var(--border-faint)',
    borderRadius: 8, padding: 4, zIndex: 30, boxShadow: '0 6px 20px rgba(0,0,0,.25)',
  }

  return (
    <div ref={ref} style={{
      display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0,
      background: 'var(--bg-card)', borderRadius: 12,
      border: isEditing ? '1px dashed var(--border-primary)' : '1px solid var(--border-faint)',
      overflow: 'hidden',
    }}>
      <div style={headerStyle}>
        <span>{title}</span>
        {isEditing && (
          <button data-testid="tile-menu-button" onClick={() => setMenuOpen(o => !o)} style={buttonStyle}>
            <MoreHorizontal size={14} />
          </button>
        )}
        {menuOpen && (
          <div style={dropdownStyle}>
            <div style={{ padding: '4px 10px', fontSize: 11, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: 0.5 }}>Size</div>
            {allowedSizes.map(size => {
              const active = size.w === currentSize.w && size.h === currentSize.h
              return (
                <button
                  key={size.w + 'x' + size.h}
                  type="button"
                  data-testid={'tile-size-' + size.w + 'x' + size.h}
                  onClick={() => { onResize(size); setMenuOpen(false) }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    background: 'transparent', border: 'none',
                    padding: '6px 10px', borderRadius: 4, cursor: 'pointer',
                    color: active ? 'var(--accent)' : 'var(--text-primary)',
                    fontSize: 13,
                  }}
                >{size.w} x {size.h}{active ? ' (current)' : ''}</button>
              )
            })}
            <div style={{ height: 1, background: 'var(--border-faint)', margin: '4px 0' }} />
            <button
              type="button"
              data-testid="tile-menu-remove"
              onClick={() => { onRemove(); setMenuOpen(false) }}
              style={{
                display: 'flex', alignItems: 'center', gap: 6, width: '100%',
                background: 'transparent', border: 'none',
                padding: '6px 10px', borderRadius: 4, cursor: 'pointer',
                color: 'var(--accent, #ef4444)', fontSize: 13, textAlign: 'left',
              }}
            ><X size={12} /> Remove</button>
          </div>
        )}
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>{children}</div>
    </div>
  )
}
```

- [ ] **Step 5: Implement catalog**

Create `client/src/components/Dashboard/tiles/catalog.ts` (uses placeholder Components for now — Task 9 fills them in):

```typescript
import type { LucideIcon } from 'lucide-react'
import { StickyNote, BarChart3, Bookmark, Sparkles } from 'lucide-react'
import type { TileKind } from '../../../types/dashboardLayout'
import TileNotes from './TileNotes'
import TilePolls from './TilePolls'
import TileStash from './TileStash'
import TileWhatsNext from './TileWhatsNext'

export interface TileSize { w: 1 | 2; h: 1 | 2 }

export interface TileContext {
  tripId: number
  addonsEnabled: Record<string, boolean>
  tripHasDestination: boolean
  tripHasJourneyLink: boolean
}

export interface TileProps {
  tripId: number
  isEditing: boolean
}

export interface TileSpec {
  id: TileKind
  label: string
  icon: LucideIcon
  defaultSize: TileSize
  allowedSizes: TileSize[]
  Component: React.ComponentType<TileProps>
  isAvailable?: (ctx: TileContext) => boolean
}

export const CATALOG: TileSpec[] = [
  {
    id: 'notes',
    label: 'Notes',
    icon: StickyNote,
    defaultSize: { w: 2, h: 1 },
    allowedSizes: [{ w: 1, h: 1 }, { w: 2, h: 1 }, { w: 1, h: 2 }, { w: 2, h: 2 }],
    Component: TileNotes,
  },
  {
    id: 'polls',
    label: 'Polls',
    icon: BarChart3,
    defaultSize: { w: 1, h: 1 },
    allowedSizes: [{ w: 1, h: 1 }, { w: 2, h: 1 }, { w: 1, h: 2 }, { w: 2, h: 2 }],
    Component: TilePolls,
  },
  {
    id: 'stash',
    label: 'Stash',
    icon: Bookmark,
    defaultSize: { w: 1, h: 1 },
    allowedSizes: [{ w: 1, h: 1 }, { w: 2, h: 1 }, { w: 1, h: 2 }, { w: 2, h: 2 }],
    Component: TileStash,
  },
  {
    id: 'whatsnext',
    label: "What's Next",
    icon: Sparkles,
    defaultSize: { w: 2, h: 1 },
    allowedSizes: [{ w: 1, h: 1 }, { w: 2, h: 1 }, { w: 2, h: 2 }],
    Component: TileWhatsNext,
  },
]

export function getTileSpec(id: TileKind): TileSpec | undefined {
  return CATALOG.find(s => s.id === id)
}
```

- [ ] **Step 6: Confirm catalog tests pass (TileBase tests still need TileBase + tile components)**

Note: catalog tests will fail until Task 9 creates the tile components. We'll run these together at the end of Task 9.

- [ ] **Step 7: Commit**

```
git add H:/Personal/Tre/client/src/components/Dashboard/tiles/catalog.ts H:/Personal/Tre/client/src/components/Dashboard/tiles/TileBase.tsx H:/Personal/Tre/client/src/components/Dashboard/tiles/catalog.test.ts H:/Personal/Tre/client/src/components/Dashboard/tiles/TileBase.test.tsx
git commit -m "feat(dashboard): tile catalog skeleton + TileBase chrome"
```

---

## Task 9: 4 collab tile wrappers

**Files:**
- Create: `client/src/components/Dashboard/tiles/TileNotes.tsx`
- Create: `client/src/components/Dashboard/tiles/TilePolls.tsx`
- Create: `client/src/components/Dashboard/tiles/TileStash.tsx`
- Create: `client/src/components/Dashboard/tiles/TileWhatsNext.tsx`

Each tile is a thin wrapper that imports the existing collab component and passes `tripId` (and any required props). They all follow the same pattern.

- [ ] **Step 1: Read CollabNotes/CollabPolls/CollabStash/WhatsNextWidget signatures**

Run: `grep -n "interface.*Props\|export default function" H:/Personal/Tre/client/src/components/Collab/CollabNotes.tsx H:/Personal/Tre/client/src/components/Collab/CollabPolls.tsx H:/Personal/Tre/client/src/components/Collab/CollabStash.tsx H:/Personal/Tre/client/src/components/Collab/WhatsNextWidget.tsx | head -30`

Capture the prop signatures. The tile wrappers must pass the same props the parent CollabPanel currently passes.

- [ ] **Step 2: Create TileNotes**

Create `client/src/components/Dashboard/tiles/TileNotes.tsx`:

```tsx
import CollabNotes from '../../Collab/CollabNotes'
import { useAuthStore } from '../../../store/authStore'
import type { TileProps } from './catalog'

export default function TileNotes({ tripId }: TileProps) {
  const { user } = useAuthStore()
  return <CollabNotes tripId={tripId} currentUser={user} />
}
```

If `CollabNotes` takes additional required props (e.g. `tripMembers`), accept them via the `TileProps` extension or read from a context. For Slice 6, keep it minimal: `tripId` + `currentUser` from auth store. If a prop is genuinely required and not in scope, return an inline `<div>Loading…</div>` and flag in the commit message.

- [ ] **Step 3: Create TilePolls (same pattern)**

```tsx
import CollabPolls from '../../Collab/CollabPolls'
import { useAuthStore } from '../../../store/authStore'
import type { TileProps } from './catalog'

export default function TilePolls({ tripId }: TileProps) {
  const { user } = useAuthStore()
  return <CollabPolls tripId={tripId} currentUser={user} />
}
```

- [ ] **Step 4: Create TileStash (same pattern)**

```tsx
import CollabStash from '../../Collab/CollabStash'
import { useAuthStore } from '../../../store/authStore'
import type { TileProps } from './catalog'

export default function TileStash({ tripId }: TileProps) {
  const { user } = useAuthStore()
  return <CollabStash tripId={tripId} currentUser={user} />
}
```

- [ ] **Step 5: Create TileWhatsNext**

`WhatsNextWidget` takes `tripMembers` only — there's no auth store dependency. Pass an empty members array for v1; the dashboard can be wired to receive members from `DashboardPanel` in Task 13:

```tsx
import WhatsNextWidget from '../../Collab/WhatsNextWidget'
import type { TileProps } from './catalog'

export default function TileWhatsNext(_: TileProps) {
  return <WhatsNextWidget tripMembers={[]} />
}
```

(Members will be threaded through in Task 13 when DashboardPanel composes everything.)

- [ ] **Step 6: Run tile + catalog tests**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Dashboard/tiles/`
Expected: catalog test (4 cases) + TileBase test (5 cases) all pass.

- [ ] **Step 7: Commit**

```
git add H:/Personal/Tre/client/src/components/Dashboard/tiles/TileNotes.tsx H:/Personal/Tre/client/src/components/Dashboard/tiles/TilePolls.tsx H:/Personal/Tre/client/src/components/Dashboard/tiles/TileStash.tsx H:/Personal/Tre/client/src/components/Dashboard/tiles/TileWhatsNext.tsx
git commit -m "feat(dashboard): 4 collab tile wrappers (Notes, Polls, Stash, What's Next)"
```

---

## Task 10: `DashboardChatSidebar`

**Files:**
- Create: `client/src/components/Dashboard/DashboardChatSidebar.tsx`

A fixed-width column that wraps `<CollabChat>`. Used as a flex sibling of the grid (NOT inside the grid).

- [ ] **Step 1: Implement**

Create `client/src/components/Dashboard/DashboardChatSidebar.tsx`:

```tsx
import CollabChat from '../Collab/CollabChat'
import { useAuthStore } from '../../store/authStore'

interface Props {
  tripId: number
  side: 'left' | 'right'
}

const SIDEBAR_WIDTH = 340

export default function DashboardChatSidebar({ tripId, side }: Props) {
  const { user } = useAuthStore()
  return (
    <div
      data-testid={'dashboard-chat-sidebar-' + side}
      style={{
        flex: '0 0 ' + SIDEBAR_WIDTH + 'px',
        background: 'var(--bg-card)',
        borderRadius: 12,
        border: '1px solid var(--border-faint)',
        overflow: 'hidden',
        display: 'flex', flexDirection: 'column', minHeight: 0,
      }}
    >
      <CollabChat tripId={tripId} currentUser={user} />
    </div>
  )
}
```

- [ ] **Step 2: Type-check**

Run: `cd H:/Personal/Tre/client && npx tsc --noEmit`
Expected: 0 new errors.

- [ ] **Step 3: Commit**

```
git add H:/Personal/Tre/client/src/components/Dashboard/DashboardChatSidebar.tsx
git commit -m "feat(dashboard): chat sidebar component"
```

---

## Task 11: `DashboardEditToolbar`

**Files:**
- Create: `client/src/components/Dashboard/DashboardEditToolbar.tsx`

Toolbar bar at the top of the dashboard with: edit-mode toggle, chat-side picker (Left/Right/Hidden), reset button (when trip override exists), save-as-default button.

- [ ] **Step 1: Implement**

Create `client/src/components/Dashboard/DashboardEditToolbar.tsx`:

```tsx
import { Edit3, Check, RotateCcw, Save } from 'lucide-react'
import type { DashboardLayout } from '../../types/dashboardLayout'

interface Props {
  isEditing: boolean
  onToggleEdit: () => void
  layout: DashboardLayout
  onSetChatSide: (side: 'left' | 'right' | 'hidden') => void
  onSaveAsDefault: () => void
  onReset: () => void
  hasTripOverride: boolean
}

const btnStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 6,
  background: 'transparent', border: '1px solid var(--border-faint)',
  borderRadius: 6, padding: '4px 10px', cursor: 'pointer',
  color: 'var(--text-primary)', fontSize: 12, fontWeight: 500,
}
const segStyle = (active: boolean): React.CSSProperties => ({
  background: active ? 'var(--accent)' : 'transparent',
  color: active ? 'var(--accent-text, white)' : 'var(--text-muted)',
  border: 'none', padding: '4px 10px', cursor: 'pointer',
  fontSize: 11, fontWeight: 600,
})

export default function DashboardEditToolbar({
  isEditing, onToggleEdit, layout, onSetChatSide,
  onSaveAsDefault, onReset, hasTripOverride,
}: Props) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 8,
      padding: '8px 12px', borderBottom: '1px solid var(--border-faint)',
      background: 'var(--bg-card)',
    }}>
      <button data-testid="dashboard-edit-toggle" onClick={onToggleEdit} style={btnStyle}>
        {isEditing ? <Check size={14} /> : <Edit3 size={14} />}
        {isEditing ? 'Done' : 'Edit layout'}
      </button>

      {isEditing && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 0, border: '1px solid var(--border-faint)', borderRadius: 6, overflow: 'hidden', marginLeft: 'auto' }}>
            <span style={{ padding: '0 10px', fontSize: 11, color: 'var(--text-faint)' }}>Chat:</span>
            <button data-testid="chat-side-left" onClick={() => onSetChatSide('left')} style={segStyle(layout.chatSide === 'left')}>Left</button>
            <button data-testid="chat-side-right" onClick={() => onSetChatSide('right')} style={segStyle(layout.chatSide === 'right')}>Right</button>
            <button data-testid="chat-side-hidden" onClick={() => onSetChatSide('hidden')} style={segStyle(layout.chatSide === 'hidden')}>Hidden</button>
          </div>

          <button data-testid="dashboard-save-default" onClick={onSaveAsDefault} style={btnStyle}>
            <Save size={14} /> Save as my default
          </button>

          {hasTripOverride && (
            <button data-testid="dashboard-reset" onClick={onReset} style={{ ...btnStyle, color: 'var(--accent, #ef4444)' }}>
              <RotateCcw size={14} /> Reset to default
            </button>
          )}
        </>
      )}
    </div>
  )
}
```

- [ ] **Step 2: Type-check**

Run: `cd H:/Personal/Tre/client && npx tsc --noEmit`
Expected: 0 new errors.

- [ ] **Step 3: Commit**

```
git add H:/Personal/Tre/client/src/components/Dashboard/DashboardEditToolbar.tsx
git commit -m "feat(dashboard): edit toolbar (chat side, save default, reset)"
```

---

## Task 12: `DashboardGrid` (react-grid-layout integration)

**Files:**
- Create: `client/src/components/Dashboard/DashboardGrid.tsx`
- Test: `client/src/components/Dashboard/DashboardGrid.test.tsx`

The grid renders tiles from `layout.tiles` using `react-grid-layout`. In edit mode, tiles are draggable (RGL's built-in drag); empty grid cells render "+" placeholder buttons that open a catalog picker (Task 13 wires the picker callback).

- [ ] **Step 1: Failing test**

Create `client/src/components/Dashboard/DashboardGrid.test.tsx`:

```typescript
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import DashboardGrid from './DashboardGrid';

describe('DashboardGrid', () => {
  const baseLayout = {
    chatSide: 'hidden' as const,
    tiles: [
      { id: 'notes' as const, x: 0, y: 0, w: 2, h: 1 },
      { id: 'polls' as const, x: 2, y: 0, w: 1, h: 1 },
    ],
  };

  it('renders one TileBase per tile in the layout', () => {
    render(<DashboardGrid tripId={1} layout={baseLayout} isEditing={false}
      onChange={vi.fn()} onAddTile={vi.fn()} />);
    expect(screen.getByText('Notes')).toBeInTheDocument();
    expect(screen.getByText('Polls')).toBeInTheDocument();
  });

  it('skips unknown tile ids silently (forward-compat)', () => {
    const layoutWithUnknown = {
      chatSide: 'hidden' as const,
      tiles: [
        { id: 'notes' as const, x: 0, y: 0, w: 1, h: 1 },
        { id: 'futurething' as never, x: 1, y: 0, w: 1, h: 1 },
      ],
    };
    expect(() => render(<DashboardGrid tripId={1} layout={layoutWithUnknown} isEditing={false}
      onChange={vi.fn()} onAddTile={vi.fn()} />)).not.toThrow();
    expect(screen.getByText('Notes')).toBeInTheDocument();
  });

  it('shows empty-cell + buttons in edit mode', () => {
    render(<DashboardGrid tripId={1} layout={baseLayout} isEditing={true}
      onChange={vi.fn()} onAddTile={vi.fn()} />);
    expect(screen.getAllByTestId(/^empty-cell-/).length).toBeGreaterThan(0);
  });

  it('does NOT show empty-cell + buttons when not editing', () => {
    render(<DashboardGrid tripId={1} layout={baseLayout} isEditing={false}
      onChange={vi.fn()} onAddTile={vi.fn()} />);
    expect(screen.queryByTestId(/^empty-cell-/)).toBeNull();
  });
});
```

- [ ] **Step 2: Confirm fails**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Dashboard/DashboardGrid.test.tsx`
Expected: fails on missing module.

- [ ] **Step 3: Implement DashboardGrid**

Create `client/src/components/Dashboard/DashboardGrid.tsx`:

```tsx
import { useMemo } from 'react'
import GridLayout from 'react-grid-layout'
import { Plus } from 'lucide-react'
import 'react-grid-layout/css/styles.css'
import 'react-resizable/css/styles.css'
import type { DashboardLayout, TileKind, TilePlacement } from '../../types/dashboardLayout'
import { CATALOG, getTileSpec, type TileSize } from './tiles/catalog'
import TileBase from './tiles/TileBase'

interface Props {
  tripId: number
  layout: DashboardLayout
  isEditing: boolean
  onChange: (next: DashboardLayout) => void
  onAddTile: (slot: { x: number; y: number }) => void
}

const COL_COUNT_FULL = 4
const COL_COUNT_WITH_CHAT = 3
const ROW_HEIGHT = 180
const MARGIN: [number, number] = [12, 12]

export default function DashboardGrid({ tripId, layout, isEditing, onChange, onAddTile }: Props) {
  const cols = layout.chatSide === 'hidden' ? COL_COUNT_FULL : COL_COUNT_WITH_CHAT

  // Filter to known tiles for rendering, but keep unknown tiles in state for forward-compat.
  const knownTiles = useMemo(
    () => layout.tiles.filter(t => getTileSpec(t.id) !== undefined),
    [layout.tiles]
  )

  const rglLayout = useMemo(
    () => knownTiles.map((t, i) => ({
      i: 'tile-' + i + '-' + t.id,
      x: Math.min(t.x, cols - t.w),
      y: t.y,
      w: t.w,
      h: t.h,
      static: !isEditing,
    })),
    [knownTiles, cols, isEditing]
  )

  // Compute "empty cells" — slots in the grid not covered by any tile.
  const emptyCells = useMemo(() => {
    if (!isEditing) return []
    const occupied = new Set<string>()
    for (const t of knownTiles) {
      for (let dx = 0; dx < t.w; dx++) {
        for (let dy = 0; dy < t.h; dy++) {
          occupied.add((t.x + dx) + ',' + (t.y + dy))
        }
      }
    }
    const maxY = knownTiles.reduce((m, t) => Math.max(m, t.y + t.h), 0)
    const cells: Array<{ x: number; y: number }> = []
    // Show one row of placeholders below the last occupied row, plus any gaps within.
    for (let y = 0; y <= maxY; y++) {
      for (let x = 0; x < cols; x++) {
        if (!occupied.has(x + ',' + y)) cells.push({ x, y })
      }
    }
    return cells
  }, [knownTiles, cols, isEditing])

  const handleLayoutChange = (next: ReadonlyArray<{ i: string; x: number; y: number; w: number; h: number }>) => {
    if (!isEditing) return
    const updated: TilePlacement[] = layout.tiles.map((t, i) => {
      const found = next.find(n => n.i === 'tile-' + i + '-' + t.id)
      if (!found) return t
      return { ...t, x: found.x, y: found.y, w: found.w as 1 | 2, h: found.h as 1 | 2 }
    })
    onChange({ ...layout, tiles: updated })
  }

  const removeTile = (index: number) => () => {
    const tiles = layout.tiles.slice()
    tiles.splice(index, 1)
    onChange({ ...layout, tiles })
  }

  const resizeTile = (index: number) => (size: TileSize) => {
    const tiles = layout.tiles.slice()
    tiles[index] = { ...tiles[index], w: size.w, h: size.h }
    onChange({ ...layout, tiles })
  }

  return (
    <div data-testid="dashboard-grid" style={{ flex: 1, minWidth: 0, position: 'relative' }}>
      <GridLayout
        className="layout"
        layout={rglLayout as never}
        cols={cols}
        rowHeight={ROW_HEIGHT}
        width={1200 /* width is overridden by parent flex sizing via WidthProvider in Task 13 wrapper */}
        margin={MARGIN}
        isDraggable={isEditing}
        isResizable={false}
        compactType="vertical"
        onLayoutChange={handleLayoutChange}
      >
        {knownTiles.map((t, i) => {
          const spec = getTileSpec(t.id)!
          const TileComponent = spec.Component
          return (
            <div key={'tile-' + i + '-' + t.id}>
              <TileBase
                title={spec.label}
                isEditing={isEditing}
                onRemove={removeTile(i)}
                onResize={resizeTile(i)}
                currentSize={{ w: t.w, h: t.h }}
                allowedSizes={spec.allowedSizes}
              >
                <TileComponent tripId={tripId} isEditing={isEditing} />
              </TileBase>
            </div>
          )
        })}
      </GridLayout>

      {/* Empty-cell + placeholders */}
      {emptyCells.map(c => (
        <button
          key={'empty-' + c.x + '-' + c.y}
          data-testid={'empty-cell-' + c.x + '-' + c.y}
          onClick={() => onAddTile(c)}
          style={{
            position: 'absolute',
            left: c.x * (1200 / cols) + MARGIN[0],
            top: c.y * (ROW_HEIGHT + MARGIN[1]) + MARGIN[1],
            width: (1200 / cols) - MARGIN[0] * 2,
            height: ROW_HEIGHT - MARGIN[1],
            background: 'rgba(0, 122, 255, 0.05)',
            border: '1px dashed var(--accent, #007AFF)',
            borderRadius: 12, color: 'var(--accent, #007AFF)',
            cursor: 'pointer', display: 'flex',
            flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            gap: 4, fontSize: 12,
          }}
        >
          <Plus size={20} />
          <span>Add tile</span>
        </button>
      ))}
    </div>
  )
}
```

NOTE: hard-coded `width: 1200` is a placeholder. Task 13 wraps this in `react-grid-layout`'s `WidthProvider` so the grid measures its parent. Keep the hard-coded value until then so unit tests render deterministically.

- [ ] **Step 4: Confirm pass**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Dashboard/DashboardGrid.test.tsx`
Expected: 4 pass.

- [ ] **Step 5: Commit**

```
git add H:/Personal/Tre/client/src/components/Dashboard/DashboardGrid.tsx H:/Personal/Tre/client/src/components/Dashboard/DashboardGrid.test.tsx
git commit -m "feat(dashboard): grid component (RGL + empty-cell placeholders)"
```

---

## Task 13: `DashboardPanel` (top-level shell + edit mode + tile picker + WidthProvider)

**Files:**
- Create: `client/src/components/Dashboard/DashboardPanel.tsx`
- Test: `client/src/components/Dashboard/DashboardPanel.test.tsx`

The top-level component composes everything: chat sidebar (when not hidden), grid, edit toolbar. Holds `isEditing` state. Holds the tile-picker modal state. Wraps `DashboardGrid` in `WidthProvider`.

- [ ] **Step 1: Failing test**

Create `client/src/components/Dashboard/DashboardPanel.test.tsx`:

```typescript
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DEFAULT_LAYOUT } from '../../types/dashboardLayout';

vi.mock('../../hooks/useDashboardLayout', () => ({
  useDashboardLayout: vi.fn(),
}));
vi.mock('../../api/client', () => ({
  collabApi: {
    getMessages: vi.fn().mockResolvedValue({ messages: [] }),
    getNotes: vi.fn().mockResolvedValue({ notes: [] }),
    getPolls: vi.fn().mockResolvedValue({ polls: [] }),
    getStash: vi.fn().mockResolvedValue({ items: [] }),
  },
  userApi: {},
}));

import { useDashboardLayout } from '../../hooks/useDashboardLayout';
const mockHook = vi.mocked(useDashboardLayout);

describe('DashboardPanel', () => {
  beforeEach(() => {
    mockHook.mockReturnValue({
      layout: DEFAULT_LAYOUT,
      setLayout: vi.fn(),
      saveAsGlobalDefault: vi.fn(),
      reset: vi.fn(),
    });
  });

  it('renders chat sidebar on the left when chatSide=left', async () => {
    const { default: DashboardPanel } = await import('./DashboardPanel');
    render(<DashboardPanel tripId={1} hasTripOverride={false} />);
    expect(screen.getByTestId('dashboard-chat-sidebar-left')).toBeInTheDocument();
  });

  it('renders chat sidebar on the right when chatSide=right', async () => {
    mockHook.mockReturnValue({
      layout: { ...DEFAULT_LAYOUT, chatSide: 'right' },
      setLayout: vi.fn(), saveAsGlobalDefault: vi.fn(), reset: vi.fn(),
    });
    const { default: DashboardPanel } = await import('./DashboardPanel');
    render(<DashboardPanel tripId={1} hasTripOverride={false} />);
    expect(screen.getByTestId('dashboard-chat-sidebar-right')).toBeInTheDocument();
  });

  it('hides chat sidebar entirely when chatSide=hidden', async () => {
    mockHook.mockReturnValue({
      layout: { ...DEFAULT_LAYOUT, chatSide: 'hidden' },
      setLayout: vi.fn(), saveAsGlobalDefault: vi.fn(), reset: vi.fn(),
    });
    const { default: DashboardPanel } = await import('./DashboardPanel');
    render(<DashboardPanel tripId={1} hasTripOverride={false} />);
    expect(screen.queryByTestId(/^dashboard-chat-sidebar-/)).toBeNull();
  });

  it('toggles edit mode when toolbar button is clicked', async () => {
    const { default: DashboardPanel } = await import('./DashboardPanel');
    render(<DashboardPanel tripId={1} hasTripOverride={false} />);
    expect(screen.queryByTestId('chat-side-left')).toBeNull();
    fireEvent.click(screen.getByTestId('dashboard-edit-toggle'));
    expect(screen.getByTestId('chat-side-left')).toBeInTheDocument();
  });

  it('shows reset button only when hasTripOverride=true', async () => {
    const { default: DashboardPanel } = await import('./DashboardPanel');
    const { rerender } = render(<DashboardPanel tripId={1} hasTripOverride={false} />);
    fireEvent.click(screen.getByTestId('dashboard-edit-toggle'));
    expect(screen.queryByTestId('dashboard-reset')).toBeNull();
    rerender(<DashboardPanel tripId={1} hasTripOverride={true} />);
    fireEvent.click(screen.getByTestId('dashboard-edit-toggle'));
    expect(screen.getByTestId('dashboard-reset')).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Confirm fails**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Dashboard/DashboardPanel.test.tsx`
Expected: fails on missing module.

- [ ] **Step 3: Implement DashboardPanel**

Create `client/src/components/Dashboard/DashboardPanel.tsx`:

```tsx
import { useState } from 'react'
import { useDashboardLayout } from '../../hooks/useDashboardLayout'
import DashboardChatSidebar from './DashboardChatSidebar'
import DashboardGrid from './DashboardGrid'
import DashboardEditToolbar from './DashboardEditToolbar'
import { CATALOG } from './tiles/catalog'
import type { TileKind, DashboardLayout } from '../../types/dashboardLayout'

interface Props {
  tripId: number
  hasTripOverride: boolean
}

export default function DashboardPanel({ tripId, hasTripOverride }: Props) {
  const { layout, setLayout, saveAsGlobalDefault, reset } = useDashboardLayout(tripId)
  const [isEditing, setIsEditing] = useState(false)
  const [pickerSlot, setPickerSlot] = useState<{ x: number; y: number } | null>(null)

  const onSetChatSide = (side: 'left' | 'right' | 'hidden') => {
    setLayout({ ...layout, chatSide: side })
  }

  const onAddTile = (slot: { x: number; y: number }) => {
    setPickerSlot(slot)
  }

  const onPickTile = (id: TileKind) => {
    if (!pickerSlot) return
    const spec = CATALOG.find(s => s.id === id)
    if (!spec) return
    const next: DashboardLayout = {
      ...layout,
      tiles: [...layout.tiles, { id, x: pickerSlot.x, y: pickerSlot.y, w: spec.defaultSize.w, h: spec.defaultSize.h }],
    }
    setLayout(next)
    setPickerSlot(null)
  }

  const chatLeft = layout.chatSide === 'left'
    ? <DashboardChatSidebar tripId={tripId} side="left" />
    : null
  const chatRight = layout.chatSide === 'right'
    ? <DashboardChatSidebar tripId={tripId} side="right" />
    : null

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <DashboardEditToolbar
        isEditing={isEditing}
        onToggleEdit={() => setIsEditing(e => !e)}
        layout={layout}
        onSetChatSide={onSetChatSide}
        onSaveAsDefault={saveAsGlobalDefault}
        onReset={reset}
        hasTripOverride={hasTripOverride}
      />
      <div style={{
        flex: 1, display: 'flex', gap: 12, padding: 12,
        overflow: 'hidden', minHeight: 0,
      }}>
        {chatLeft}
        <DashboardGrid
          tripId={tripId}
          layout={layout}
          isEditing={isEditing}
          onChange={setLayout}
          onAddTile={onAddTile}
        />
        {chatRight}
      </div>

      {pickerSlot && (
        <div
          data-testid="tile-picker-modal"
          onClick={e => { if (e.target === e.currentTarget) setPickerSlot(null) }}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100,
          }}
        >
          <div style={{
            background: 'var(--bg-card)', borderRadius: 12, padding: 20, minWidth: 320,
            boxShadow: '0 10px 40px rgba(0,0,0,.3)',
          }}>
            <h3 style={{ margin: '0 0 12px 0', fontSize: 14 }}>Pick a tile</h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {CATALOG.map(spec => {
                const Icon = spec.icon
                return (
                  <button
                    key={spec.id}
                    data-testid={'picker-tile-' + spec.id}
                    onClick={() => onPickTile(spec.id)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8,
                      padding: '10px 12px', borderRadius: 8,
                      background: 'var(--bg-elevated, #1f1f1f)', border: '1px solid var(--border-faint)',
                      cursor: 'pointer', color: 'var(--text-primary)', fontSize: 13,
                    }}
                  >
                    <Icon size={16} />
                    {spec.label}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
```

- [ ] **Step 4: Confirm tests pass**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Dashboard/DashboardPanel.test.tsx`
Expected: 5 pass.

- [ ] **Step 5: Commit**

```
git add H:/Personal/Tre/client/src/components/Dashboard/DashboardPanel.tsx H:/Personal/Tre/client/src/components/Dashboard/DashboardPanel.test.tsx
git commit -m "feat(dashboard): top-level DashboardPanel + tile picker modal"
```

---

## Task 14: Trip nav integration + version bump

**Files:**
- Modify: trip layout / nav file (find via `grep`)
- Modify: `client/package.json`, `server/package.json` (version bump)

- [ ] **Step 1: Locate the trip-tab registration site**

Run: `grep -rn "Collab\|/collab\|tripTabs\|trip-nav" H:/Personal/Tre/client/src/pages H:/Personal/Tre/client/src/components/Layout 2>/dev/null | grep -v test | head -20`

Identify the file(s) where trip tabs are declared (e.g. `TripPage.tsx`, `TripLayout.tsx`, `TripNav.tsx`). Read the surrounding context to understand the registration pattern.

- [ ] **Step 2: Register Dashboard tab conditional on addon**

In the identified file, add a new tab entry for Dashboard, gated on the `dashboard` addon being enabled. The exact code depends on the existing pattern; the conceptual change is:

```typescript
// Pseudo-code — adapt to whatever pattern the file uses
const tabs = [
  isAddonEnabled('dashboard') && { id: 'dashboard', label: 'Dashboard', icon: LayoutGrid, path: 'dashboard' },
  isAddonEnabled('collab') && { id: 'collab', label: 'Collab', icon: Users, path: 'collab' },
  // ... existing tabs
].filter(Boolean)
```

Ensure Dashboard sorts by `sort_order` from the addon row (1) so it appears first when enabled.

Also add the route mount (in the trip router, alongside other tab routes):

```tsx
<Route path="dashboard" element={<DashboardPanel tripId={tripId} hasTripOverride={hasTripOverride} />} />
```

`hasTripOverride` is true if a row exists in `user_dashboard_layouts` for `(currentUserId, tripId)`. To keep this simple for v1, derive it on the client by inspecting the most recent fetched layout response (when GET returns a non-default layout AND we know there's a saved row for this trip). The cleanest implementation: have the GET response include a `source` field (`'default' | 'global' | 'trip'`), so the client knows. Add this to the route in Task 4 if not already present.

If `source` field is too invasive to add now, a quick workaround: pass `hasTripOverride={false}` for v1, and the Reset button only becomes visible after the user makes their first change (since after that, an override exists). Document the limitation in the commit message.

- [ ] **Step 3: Bump versions**

Edit `H:/Personal/Tre/client/package.json` line 3 → `"version": "3.1.0-beta.6",`
Edit `H:/Personal/Tre/server/package.json` line 3 → `"version": "3.1.0-beta.6",`

- [ ] **Step 4: Run full server suite**

Run: `cd H:/Personal/Tre/server && npx vitest run`
Expected: all dashboard tests pass + no regressions in pre-existing tests. Note any pre-existing failures (don't fix here).

- [ ] **Step 5: Run full client suite**

Run: `cd H:/Personal/Tre/client && npx vitest run`
Expected: all dashboard tests pass + no regressions.

- [ ] **Step 6: Type-check both**

Run: `cd H:/Personal/Tre/server && npx tsc --noEmit && cd H:/Personal/Tre/client && npx tsc --noEmit`
Expected: 0 new errors in either.

- [ ] **Step 7: Commit nav + version bump**

```
git add <trip-nav-file-path> H:/Personal/Tre/client/package.json H:/Personal/Tre/server/package.json
git commit -m "chore: bump version to 3.1.0-beta.6 + dashboard nav integration"
```

---

## Self-Review

Before declaring Slice 6 done:

1. Admin enables `dashboard` addon → trip nav shows new "Dashboard" tab as the first entry.
2. Open `/trips/<id>/dashboard` → see chat sidebar (left) + 3 default tiles (Notes, Polls, Stash).
3. Click "Edit layout" → tiles get dashed border + menu icon; empty cells show "+" placeholders.
4. Drag a tile → snaps to new position; layout PUTs to server (check Network tab); reload preserves.
5. Click a tile menu → resize options shown for that tile's allowed sizes; pick one → tile resizes; layout persists.
6. Click "Add tile" on an empty cell → modal appears with 4 tile types; pick one → tile drops at that cell.
7. Click "Save as my default" → toast confirms; open another trip's dashboard → same custom layout shown.
8. Modify trip layout, then click "Reset to default" → reverts to global default; row removed from DB.
9. Set chat to Hidden → grid expands to 4 cols, sidebar disappears; persists across reload.
10. Set chat to Right → sidebar moves to right; grid stays at 3 cols.
11. Mobile (resize < 1024px) → tiles stack vertically; chat sidebar collapses to a header tap (deferred — see note in spec); no edit handles.
12. Container at 3.1.0-beta.6 builds and runs.

## Coverage check vs spec "Slice 6" section

- New `dashboard` addon (`type='trip'`, default disabled) → Task 1 ✅
- `/trips/:id/dashboard` route + DashboardPanel → Tasks 13, 14 ✅
- Chat sidebar (left/right/hidden) → Tasks 10, 13 ✅
- `react-grid-layout` integration with column-snap, 4 sizes → Tasks 7, 8, 12 ✅
- Edit mode + empty-cell "+" placeholders → Tasks 8, 12, 13 ✅
- 4 tiles: Notes, Polls, Stash, What's Next → Tasks 8, 9 ✅
- Reset to global default + Save as default → Tasks 6, 11, 13 ✅
- Mobile vertical stack — partially deferred. The Slice 6 grid uses `react-grid-layout` width-based responsive breakpoints; full mobile vertical-stack rendering belongs in Task 14 nav integration. If mobile is critical for beta.6, add a `breakpoints` prop to `<GridLayout>` and explicit single-column layout for `<sm`. Otherwise document the deferral and ship.
- Storage + API (table, schema, service, routes) → Tasks 1, 2, 3, 4 ✅
- Hook → Task 6 ✅
- Tests for schema, service, routes, hook, grid, panel → Tasks 2, 3, 4, 6, 8, 12, 13 ✅

## Notes for the engineer

- Pre-commit hooks run; never `--no-verify`.
- Forward-compat: the grid silently skips tiles whose `id` is unknown to the catalog. This means a user who saved a layout on beta.7 (with a `weather` tile) and then rolls back to beta.6 won't crash — the weather tile is just hidden; layout is preserved on next save.
- The hard-coded `width: 1200` in Task 12 is a known v1 limitation. Replace with `react-grid-layout`'s `WidthProvider` when polishing for production. For unit tests with jsdom (which has no layout), the hard-coded width gives deterministic test rendering.
- The `hasTripOverride` prop in Task 14 has a workaround documented inline. If Reset button visibility matters, do the `source` field route extension instead.
