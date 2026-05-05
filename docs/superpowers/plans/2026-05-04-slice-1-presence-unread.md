# Trek 3.1.0 — Slice 1: Presence + In-App Notifications

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `3.1.0-beta.1` — online dots per trip member, unread badges on Collab tabs (Chat/Notes/Polls/Stash), driven off existing WS rooms and a new `collab_unread_cursor` table.

**Architecture:** One SQLite table for per-(user, trip, channel) last-seen cursors. Server exposes `GET /collab/unread`, `POST /collab/unread/:channel/seen`, `GET /collab/presence`. WS broadcasts `presence:update` on join/leave to the trip room. Client adds `useCollabPresence` and `useCollabUnread` hooks consumed by `CollabPanel.tsx`. Optimistic count bumping rides on existing collab WS event types; explicit mark-seen on tab activation.

**Tech Stack:** better-sqlite3, Express, native `ws`, React 18 + Zustand, Vitest + supertest (server), Vitest + @testing-library/react (client).

---

## File Structure

**Server — create:** `services/collabUnreadService.ts`, `routes/collabUnread.ts`
**Server — modify:** `db/migrations.ts`, `websocket.ts`, `app.ts`
**Server — test:** `tests/unit/services/collabUnreadService.test.ts`, `tests/unit/services/websocketPresence.test.ts`, `tests/integration/collabUnread.test.ts`

**Client — create:** `hooks/useCollabPresence.ts`, `hooks/useCollabUnread.ts`
**Client — modify:** `api/client.ts`, `components/Collab/CollabPanel.tsx`
**Client — test:** `hooks/useCollabPresence.test.ts`, `hooks/useCollabUnread.test.ts`, extend `components/Collab/CollabPanel.test.tsx`

**Version bump:** `client/package.json`, `server/package.json` → `3.1.0-beta.1`

---

## Task 1: Add `collab_unread_cursor` migration

**Files:**
- Modify: `server/src/db/migrations.ts` (append to `migrations` array)
- Test: `server/tests/unit/services/collabUnreadService.test.ts` (create)

- [ ] **Step 1: Inspect migration tail**

Run: `grep -c "^    () =>" H:/Personal/Tre/server/src/db/migrations.ts`
Expected: prints N. The new migration becomes index N (0-indexed).

- [ ] **Step 2: Append migration**

Open `server/src/db/migrations.ts`. Find the closing `];` of the `migrations` array. Append as the last entry:

```typescript
    () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS collab_unread_cursor (
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
          channel TEXT NOT NULL,
          last_seen_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, trip_id, channel)
        );
        CREATE INDEX IF NOT EXISTS idx_collab_unread_cursor_user
          ON collab_unread_cursor(user_id, trip_id);
      `);
    },
```

- [ ] **Step 3: Smoke test**

Create `server/tests/unit/services/collabUnreadService.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest';

const { testDb } = vi.hoisted(() => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  return { testDb: db };
});

vi.mock('../../../src/db/database', () => ({ db: testDb, canAccessTrip: () => true }));

describe('collab_unread_cursor migration', () => {
  it('creates the table', async () => {
    const { default: runMigrations } = await import('../../../src/db/migrations');
    runMigrations(testDb);
    const cols = testDb.prepare("PRAGMA table_info('collab_unread_cursor')").all() as Array<{ name: string }>;
    expect(cols.map(c => c.name).sort()).toEqual(['channel', 'last_seen_at', 'trip_id', 'user_id']);
  });
});
```

- [ ] **Step 4: Run**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/unit/services/collabUnreadService.test.ts`
Expected: 1 passed.

- [ ] **Step 5: Commit**

```
git add server/src/db/migrations.ts server/tests/unit/services/collabUnreadService.test.ts
git commit -m "feat(collab): add collab_unread_cursor table"
```

---

## Task 2: Implement `collabUnreadService`

**Files:**
- Create: `server/src/services/collabUnreadService.ts`
- Test: `server/tests/unit/services/collabUnreadService.test.ts` (extend)

- [ ] **Step 1: Append failing tests**

Append to `server/tests/unit/services/collabUnreadService.test.ts`:

```typescript
describe('collabUnreadService', () => {
  beforeAll(async () => {
    const { default: runMigrations } = await import('../../../src/db/migrations');
    runMigrations(testDb);
    testDb.exec(`
      INSERT OR IGNORE INTO users (id, username, email, password_hash, role) VALUES (1, 'alice', 'a@x', 'h', 'user');
      INSERT OR IGNORE INTO users (id, username, email, password_hash, role) VALUES (2, 'bob', 'b@x', 'h', 'user');
      INSERT OR IGNORE INTO trips (id, user_id, name, start_date, end_date) VALUES (1, 1, 'T', '2026-06-01', '2026-06-02');
    `);
  });

  it('returns zeros for fresh user', async () => {
    const svc = await import('../../../src/services/collabUnreadService');
    expect(svc.getUnreadCounts(1, 2)).toEqual({ chat: 0, notes: 0, polls: 0, stash: 0 });
  });

  it('counts items created after last_seen_at', async () => {
    const now = Date.now();
    testDb.prepare(
      'INSERT OR REPLACE INTO collab_unread_cursor (user_id, trip_id, channel, last_seen_at) VALUES (?,?,?,?)'
    ).run(2, 1, 'chat', now - 1000);
    testDb.prepare(
      "INSERT INTO collab_messages (trip_id, user_id, text, created_at) VALUES (?, ?, ?, datetime('now'))"
    ).run(1, 1, 'hi');
    const svc = await import('../../../src/services/collabUnreadService');
    expect(svc.getUnreadCounts(1, 2).chat).toBe(1);
  });

  it('markSeen upserts cursor to now', async () => {
    const svc = await import('../../../src/services/collabUnreadService');
    svc.markSeen(1, 2, 'notes');
    const row = testDb.prepare(
      'SELECT last_seen_at FROM collab_unread_cursor WHERE user_id=? AND trip_id=? AND channel=?'
    ).get(2, 1, 'notes') as { last_seen_at: number };
    expect(row.last_seen_at).toBeGreaterThan(Date.now() - 5000);
  });

  it('rejects unknown channel', async () => {
    const svc = await import('../../../src/services/collabUnreadService');
    expect(() => svc.markSeen(1, 2, 'invalid' as never)).toThrow(/channel/);
  });
});
```

- [ ] **Step 2: Confirm fails**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/unit/services/collabUnreadService.test.ts`
Expected: 4 fails (module not found).

- [ ] **Step 3: Implement service**

Create `server/src/services/collabUnreadService.ts`:

```typescript
import { db } from '../db/database';

export type CollabChannel = 'chat' | 'notes' | 'polls' | 'stash';
const CHANNELS: CollabChannel[] = ['chat', 'notes', 'polls', 'stash'];

export interface UnreadCounts {
  chat: number;
  notes: number;
  polls: number;
  stash: number;
}

const TABLE_BY_CHANNEL: Record<CollabChannel, { table: string; tsCol: string }> = {
  chat:  { table: 'collab_messages', tsCol: 'created_at' },
  notes: { table: 'collab_notes',    tsCol: 'updated_at' },
  polls: { table: 'collab_polls',    tsCol: 'created_at' },
  stash: { table: 'collab_stash',    tsCol: 'created_at' },
};

function getCursorMs(userId: number, tripId: number, channel: CollabChannel): number {
  const row = db.prepare(
    'SELECT last_seen_at FROM collab_unread_cursor WHERE user_id=? AND trip_id=? AND channel=?'
  ).get(userId, tripId, channel) as { last_seen_at: number } | undefined;
  return row?.last_seen_at ?? 0;
}

function countSince(table: string, tsCol: string, tripId: number, sinceMs: number, excludeUserId: number): number {
  const row = db.prepare(
    `SELECT COUNT(*) AS n FROM ${table}
       WHERE trip_id = ?
         AND user_id != ?
         AND CAST(strftime('%s', ${tsCol}) AS INTEGER) * 1000 > ?`
  ).get(tripId, excludeUserId, sinceMs) as { n: number };
  return row.n;
}

export function getUnreadCounts(tripId: number, userId: number): UnreadCounts {
  const out: UnreadCounts = { chat: 0, notes: 0, polls: 0, stash: 0 };
  for (const ch of CHANNELS) {
    const cursor = getCursorMs(userId, tripId, ch);
    const { table, tsCol } = TABLE_BY_CHANNEL[ch];
    out[ch] = countSince(table, tsCol, tripId, cursor, userId);
  }
  return out;
}

export function markSeen(tripId: number, userId: number, channel: CollabChannel): void {
  if (!CHANNELS.includes(channel)) {
    throw new Error(`unknown channel: ${channel}`);
  }
  db.prepare(
    `INSERT INTO collab_unread_cursor (user_id, trip_id, channel, last_seen_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, trip_id, channel) DO UPDATE SET last_seen_at = excluded.last_seen_at`
  ).run(userId, tripId, channel, Date.now());
}
```

- [ ] **Step 4: Confirm pass**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/unit/services/collabUnreadService.test.ts`
Expected: 5 pass.

- [ ] **Step 5: Commit**

```
git add server/src/services/collabUnreadService.ts server/tests/unit/services/collabUnreadService.test.ts
git commit -m "feat(collab): add collabUnreadService"
```

---

## Task 3: Per-trip presence helper + `presence:update` broadcasts

**Files:**
- Modify: `server/src/websocket.ts`
- Test: `server/tests/unit/services/websocketPresence.test.ts` (create)

- [ ] **Step 1: Failing test**

Create `server/tests/unit/services/websocketPresence.test.ts`:

```typescript
import { describe, it, expect, vi, beforeAll } from 'vitest';
import http from 'node:http';
import WebSocket from 'ws';

vi.mock('../../../src/db/database', () => ({
  db: { prepare: () => ({ get: () => ({ id: 1, username: 'alice', email: 'a', role: 'user', mfa_enabled: 0 }) }) },
  canAccessTrip: () => true,
}));
vi.mock('../../../src/services/ephemeralTokens', () => ({
  consumeEphemeralToken: () => 1,
}));

describe('per-trip presence', () => {
  let server: http.Server;
  let port: number;

  beforeAll(async () => {
    const { setupWebSocket } = await import('../../../src/websocket');
    server = http.createServer();
    setupWebSocket(server);
    await new Promise<void>(r => server.listen(0, () => r()));
    port = (server.address() as { port: number }).port;
  });

  it('broadcasts presence:update when a client joins', async () => {
    const ws1 = new WebSocket(`ws://localhost:${port}/ws?token=x`);
    await new Promise<void>(r => ws1.on('open', () => r()));
    ws1.send(JSON.stringify({ type: 'join', tripId: 1 }));
    await new Promise(r => setTimeout(r, 50));

    const ws2 = new WebSocket(`ws://localhost:${port}/ws?token=x`);
    await new Promise<void>(r => ws2.on('open', () => r()));

    const presenceP = new Promise<unknown>((resolve) => {
      ws1.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'presence:update') resolve(msg);
      });
    });
    ws2.send(JSON.stringify({ type: 'join', tripId: 1 }));
    const msg = await Promise.race([presenceP, new Promise(r => setTimeout(() => r(null), 500))]);
    expect(msg).toMatchObject({ type: 'presence:update', tripId: 1 });

    ws1.close(); ws2.close();
  });

  it('getOnlineUserIdsForTrip returns user ids in the room', async () => {
    const { getOnlineUserIdsForTrip } = await import('../../../src/websocket');
    const ws = new WebSocket(`ws://localhost:${port}/ws?token=x`);
    await new Promise<void>(r => ws.on('open', () => r()));
    ws.send(JSON.stringify({ type: 'join', tripId: 2 }));
    await new Promise(r => setTimeout(r, 50));
    expect(getOnlineUserIdsForTrip(2).has(1)).toBe(true);
    ws.close();
  });
});
```

- [ ] **Step 2: Confirm fails**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/unit/services/websocketPresence.test.ts`
Expected: fails on missing export and/or no broadcast.

- [ ] **Step 3: Add helpers + broadcast**

Edit `server/src/websocket.ts`:

a) Replace the existing `getOnlineUserIds` block + the export line at the end of the file (around lines 207–219) with:

```typescript
function getOnlineUserIds(): Set<number> {
  const ids = new Set<number>();
  if (!wss) return ids;
  for (const ws of wss.clients) {
    const nws = ws as NomadWebSocket;
    if (nws.readyState !== 1) continue;
    const user = socketUser.get(nws);
    if (user) ids.add(user.id);
  }
  return ids;
}

function getOnlineUserIdsForTrip(tripId: number): Set<number> {
  const ids = new Set<number>();
  const room = rooms.get(Number(tripId));
  if (!room) return ids;
  for (const ws of room) {
    if (ws.readyState !== 1) continue;
    const user = socketUser.get(ws);
    if (user) ids.add(user.id);
  }
  return ids;
}

function broadcastPresence(tripId: number): void {
  const room = rooms.get(tripId);
  if (!room) return;
  const online = Array.from(getOnlineUserIdsForTrip(tripId));
  for (const ws of room) {
    if (ws.readyState !== 1) continue;
    ws.send(JSON.stringify({ type: 'presence:update', tripId, online }));
  }
}

export { setupWebSocket, broadcast, broadcastToUser, getOnlineUserIds, getOnlineUserIdsForTrip };
```

b) In the `'join'` message handler (around line 140), right after `nws.send(JSON.stringify({ type: 'joined', tripId }));`, add:

```typescript
        broadcastPresence(tripId);
```

c) In `leaveRoom` (around line 164), right after `room.delete(ws);` (before the empty-room check), add:

```typescript
  broadcastPresence(tripId);
```

- [ ] **Step 4: Confirm pass**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/unit/services/websocketPresence.test.ts`
Expected: 2 pass.

- [ ] **Step 5: Commit**

```
git add server/src/websocket.ts server/tests/unit/services/websocketPresence.test.ts
git commit -m "feat(ws): per-trip presence + presence:update broadcast"
```

---

## Task 4: REST routes for unread + presence

**Files:**
- Create: `server/src/routes/collabUnread.ts`
- Modify: `server/src/app.ts`
- Test: `server/tests/integration/collabUnread.test.ts`

- [ ] **Step 1: Failing integration test**

Create `server/tests/integration/collabUnread.test.ts`:

```typescript
import { describe, it, expect, vi, beforeAll } from 'vitest';
import request from 'supertest';
import type { Application } from 'express';

const { testDb, dbMock } = vi.hoisted(() => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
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
  testDb.exec(`
    INSERT OR IGNORE INTO users (id, username, email, password_hash, role) VALUES (1, 'alice', 'a@x', 'h', 'user');
    INSERT OR IGNORE INTO trips (id, user_id, name, start_date, end_date) VALUES (1, 1, 'T', '2026-06-01', '2026-06-02');
  `);
  const { default: createApp } = await import('../../src/app');
  app = createApp();
  const jwt = await import('jsonwebtoken');
  token = jwt.default.sign({ id: 1, username: 'alice', role: 'user' }, 'test-jwt-secret-for-trek-testing-only');
});

describe('GET /api/trips/:id/collab/unread', () => {
  it('returns zeros for fresh user', async () => {
    const res = await request(app).get('/api/trips/1/collab/unread').set('Cookie', `token=${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ chat: 0, notes: 0, polls: 0, stash: 0 });
  });
});

describe('POST /api/trips/:id/collab/unread/:channel/seen', () => {
  it('upserts cursor and is idempotent', async () => {
    const r1 = await request(app).post('/api/trips/1/collab/unread/chat/seen').set('Cookie', `token=${token}`);
    expect(r1.status).toBe(204);
    const r2 = await request(app).post('/api/trips/1/collab/unread/chat/seen').set('Cookie', `token=${token}`);
    expect(r2.status).toBe(204);
    const row = testDb.prepare(
      'SELECT * FROM collab_unread_cursor WHERE user_id=? AND trip_id=? AND channel=?'
    ).get(1, 1, 'chat');
    expect(row).toBeDefined();
  });

  it('rejects unknown channel', async () => {
    const res = await request(app).post('/api/trips/1/collab/unread/bogus/seen').set('Cookie', `token=${token}`);
    expect(res.status).toBe(400);
  });
});

describe('GET /api/trips/:id/collab/presence', () => {
  it('returns an online array', async () => {
    const res = await request(app).get('/api/trips/1/collab/presence').set('Cookie', `token=${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.online)).toBe(true);
  });
});
```

- [ ] **Step 2: Confirm fails**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/integration/collabUnread.test.ts`
Expected: 4 routes return 404.

- [ ] **Step 3: Create router**

Create `server/src/routes/collabUnread.ts`:

```typescript
import express, { Request, Response } from 'express';
import { authenticate } from '../middleware/auth';
import { AuthRequest } from '../types';
import { canAccessTrip } from '../db/database';
import { getOnlineUserIdsForTrip } from '../websocket';
import {
  getUnreadCounts,
  markSeen,
  CollabChannel,
} from '../services/collabUnreadService';

const router = express.Router({ mergeParams: true });
const VALID_CHANNELS: CollabChannel[] = ['chat', 'notes', 'polls', 'stash'];

router.get('/unread', authenticate, (req: Request, res: Response) => {
  const authReq = req as AuthRequest;
  const tripId = Number(req.params.tripId);
  if (!canAccessTrip(tripId, authReq.user.id)) return res.status(404).json({ error: 'Trip not found' });
  res.json(getUnreadCounts(tripId, authReq.user.id));
});

router.post('/unread/:channel/seen', authenticate, (req: Request, res: Response) => {
  const authReq = req as AuthRequest;
  const tripId = Number(req.params.tripId);
  const channel = req.params.channel as CollabChannel;
  if (!VALID_CHANNELS.includes(channel)) return res.status(400).json({ error: 'Invalid channel' });
  if (!canAccessTrip(tripId, authReq.user.id)) return res.status(404).json({ error: 'Trip not found' });
  markSeen(tripId, authReq.user.id, channel);
  res.status(204).end();
});

router.get('/presence', authenticate, (req: Request, res: Response) => {
  const authReq = req as AuthRequest;
  const tripId = Number(req.params.tripId);
  if (!canAccessTrip(tripId, authReq.user.id)) return res.status(404).json({ error: 'Trip not found' });
  res.json({ online: Array.from(getOnlineUserIdsForTrip(tripId)) });
});

export default router;
```

- [ ] **Step 4: Mount router**

Edit `server/src/app.ts`. Find (around line 31):

```typescript
import collabRoutes from './routes/collab';
```

Add directly below:

```typescript
import collabUnreadRoutes from './routes/collabUnread';
```

Find (around line 252):

```typescript
app.use('/api/trips/:tripId/collab', collabRoutes);
```

Add directly below:

```typescript
app.use('/api/trips/:tripId/collab', collabUnreadRoutes);
```

- [ ] **Step 5: Confirm pass**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/integration/collabUnread.test.ts`
Expected: 4 pass.

- [ ] **Step 6: Commit**

```
git add server/src/routes/collabUnread.ts server/src/app.ts server/tests/integration/collabUnread.test.ts
git commit -m "feat(collab): unread + presence REST endpoints"
```

---

## Task 5: Extend client `collabApi`

**Files:**
- Modify: `client/src/api/client.ts`

- [ ] **Step 1: Add three methods**

Open `client/src/api/client.ts`. Find the `promoteStash:` line (around 493 — last entry of `collabApi`). Insert directly before the closing `}` of `collabApi`:

```typescript
  // ── Unread + Presence (3.1.0-beta.1) ──
  getUnread: (tripId: number | string) => apiClient.get(`/trips/${tripId}/collab/unread`).then(r => r.data as { chat: number; notes: number; polls: number; stash: number }),
  markSeen: (tripId: number | string, channel: 'chat' | 'notes' | 'polls' | 'stash') => apiClient.post(`/trips/${tripId}/collab/unread/${channel}/seen`).then(() => undefined),
  getPresence: (tripId: number | string) => apiClient.get(`/trips/${tripId}/collab/presence`).then(r => r.data as { online: number[] }),
```

- [ ] **Step 2: Type-check**

Run: `cd H:/Personal/Tre/client && npx tsc --noEmit`
Expected: 0 errors related to `collabApi`.

- [ ] **Step 3: Commit**

```
git add client/src/api/client.ts
git commit -m "feat(collab): unread + presence client API methods"
```

---

## Task 6: `useCollabPresence` hook

**Files:**
- Create: `client/src/hooks/useCollabPresence.ts`
- Test: `client/src/hooks/useCollabPresence.test.ts`

- [ ] **Step 1: Failing test**

Create `client/src/hooks/useCollabPresence.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

vi.mock('../api/client', () => ({
  collabApi: { getPresence: vi.fn().mockResolvedValue({ online: [1, 2] }) },
}));
const wsListeners: Array<(e: Record<string, unknown>) => void> = [];
vi.mock('../api/websocket', () => ({
  addListener: (fn: (e: Record<string, unknown>) => void) => { wsListeners.push(fn); },
  removeListener: (fn: (e: Record<string, unknown>) => void) => {
    const i = wsListeners.indexOf(fn); if (i >= 0) wsListeners.splice(i, 1);
  },
}));

import { useCollabPresence } from './useCollabPresence';

describe('useCollabPresence', () => {
  beforeEach(() => { wsListeners.length = 0; });

  it('fetches initial presence', async () => {
    const { result } = renderHook(() => useCollabPresence(1));
    await waitFor(() => expect(result.current.size).toBe(2));
    expect(result.current.has(1)).toBe(true);
    expect(result.current.has(2)).toBe(true);
  });

  it('updates on presence:update for the trip', async () => {
    const { result } = renderHook(() => useCollabPresence(1));
    await waitFor(() => expect(result.current.size).toBe(2));
    act(() => { wsListeners.forEach(fn => fn({ type: 'presence:update', tripId: 1, online: [1, 2, 3] })); });
    expect(result.current.has(3)).toBe(true);
  });

  it('ignores presence:update for other trips', async () => {
    const { result } = renderHook(() => useCollabPresence(1));
    await waitFor(() => expect(result.current.size).toBe(2));
    act(() => { wsListeners.forEach(fn => fn({ type: 'presence:update', tripId: 99, online: [9] })); });
    expect(result.current.has(9)).toBe(false);
  });
});
```

- [ ] **Step 2: Confirm fails**

Run: `cd H:/Personal/Tre/client && npx vitest run src/hooks/useCollabPresence.test.ts`
Expected: 3 fails on missing module.

- [ ] **Step 3: Implement hook**

Create `client/src/hooks/useCollabPresence.ts`:

```typescript
import { useEffect, useState } from 'react'
import { collabApi } from '../api/client'
import { addListener, removeListener } from '../api/websocket'

export function useCollabPresence(tripId: number | string): Set<number> {
  const [online, setOnline] = useState<Set<number>>(new Set())

  useEffect(() => {
    let cancelled = false
    collabApi.getPresence(tripId)
      .then(({ online: ids }) => { if (!cancelled) setOnline(new Set(ids)) })
      .catch(() => { /* silent */ })

    const onMsg = (msg: Record<string, unknown>) => {
      if (msg.type !== 'presence:update') return
      if (Number(msg.tripId) !== Number(tripId)) return
      const ids = msg.online as number[] | undefined
      if (Array.isArray(ids)) setOnline(new Set(ids))
    }
    addListener(onMsg)
    return () => { cancelled = true; removeListener(onMsg) }
  }, [tripId])

  return online
}
```

- [ ] **Step 4: Confirm pass**

Run: `cd H:/Personal/Tre/client && npx vitest run src/hooks/useCollabPresence.test.ts`
Expected: 3 pass.

- [ ] **Step 5: Commit**

```
git add client/src/hooks/useCollabPresence.ts client/src/hooks/useCollabPresence.test.ts
git commit -m "feat(collab): useCollabPresence hook"
```

---

## Task 7: `useCollabUnread` hook

**Files:**
- Create: `client/src/hooks/useCollabUnread.ts`
- Test: `client/src/hooks/useCollabUnread.test.ts`

- [ ] **Step 1: Failing test**

Create `client/src/hooks/useCollabUnread.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const markSeen = vi.fn().mockResolvedValue(undefined);
vi.mock('../api/client', () => ({
  collabApi: {
    getUnread: vi.fn().mockResolvedValue({ chat: 3, notes: 0, polls: 1, stash: 0 }),
    markSeen,
  },
}));
const wsListeners: Array<(e: Record<string, unknown>) => void> = [];
vi.mock('../api/websocket', () => ({
  addListener: (fn: (e: Record<string, unknown>) => void) => { wsListeners.push(fn); },
  removeListener: (fn: (e: Record<string, unknown>) => void) => {
    const i = wsListeners.indexOf(fn); if (i >= 0) wsListeners.splice(i, 1);
  },
}));

import { useCollabUnread } from './useCollabUnread';

describe('useCollabUnread', () => {
  beforeEach(() => { wsListeners.length = 0; markSeen.mockClear(); });

  it('fetches initial counts', async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.chat).toBe(3));
    expect(result.current.counts.polls).toBe(1);
  });

  it('bumps chat on message:created', async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.chat).toBe(3));
    act(() => { wsListeners.forEach(fn => fn({ type: 'message:created', tripId: 1 })); });
    expect(result.current.counts.chat).toBe(4);
  });

  it('ignores events for other trips', async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.chat).toBe(3));
    act(() => { wsListeners.forEach(fn => fn({ type: 'message:created', tripId: 99 })); });
    expect(result.current.counts.chat).toBe(3);
  });

  it('markChannelSeen zeroes count and calls API', async () => {
    const { result } = renderHook(() => useCollabUnread(1));
    await waitFor(() => expect(result.current.counts.chat).toBe(3));
    await act(async () => { await result.current.markChannelSeen('chat'); });
    expect(result.current.counts.chat).toBe(0);
    expect(markSeen).toHaveBeenCalledWith(1, 'chat');
  });
});
```

- [ ] **Step 2: Confirm fails**

Run: `cd H:/Personal/Tre/client && npx vitest run src/hooks/useCollabUnread.test.ts`
Expected: fails on missing module.

- [ ] **Step 3: Implement hook**

Create `client/src/hooks/useCollabUnread.ts`:

```typescript
import { useCallback, useEffect, useState } from 'react'
import { collabApi } from '../api/client'
import { addListener, removeListener } from '../api/websocket'

export type CollabChannel = 'chat' | 'notes' | 'polls' | 'stash'
export interface UnreadCounts { chat: number; notes: number; polls: number; stash: number }

const ZERO: UnreadCounts = { chat: 0, notes: 0, polls: 0, stash: 0 }

const EVENT_TO_CHANNEL: Record<string, CollabChannel> = {
  'message:created': 'chat',
  'note:created': 'notes',
  'note:updated': 'notes',
  'poll:created': 'polls',
  'collab:stash:created': 'stash',
}

export function useCollabUnread(tripId: number | string) {
  const [counts, setCounts] = useState<UnreadCounts>(ZERO)

  useEffect(() => {
    let cancelled = false
    collabApi.getUnread(tripId)
      .then(c => { if (!cancelled) setCounts(c) })
      .catch(() => { /* silent */ })

    const onMsg = (msg: Record<string, unknown>) => {
      const ch = EVENT_TO_CHANNEL[String(msg.type)]
      if (!ch) return
      if (Number(msg.tripId) !== Number(tripId)) return
      setCounts(prev => ({ ...prev, [ch]: prev[ch] + 1 }))
    }
    addListener(onMsg)
    return () => { cancelled = true; removeListener(onMsg) }
  }, [tripId])

  const markChannelSeen = useCallback(async (channel: CollabChannel) => {
    setCounts(prev => ({ ...prev, [channel]: 0 }))
    try { await collabApi.markSeen(tripId, channel) } catch { /* silent */ }
  }, [tripId])

  return { counts, markChannelSeen }
}
```

- [ ] **Step 4: Confirm pass**

Run: `cd H:/Personal/Tre/client && npx vitest run src/hooks/useCollabUnread.test.ts`
Expected: 4 pass.

- [ ] **Step 5: Commit**

```
git add client/src/hooks/useCollabUnread.ts client/src/hooks/useCollabUnread.test.ts
git commit -m "feat(collab): useCollabUnread hook with optimistic bumps"
```

---

## Task 8: Wire badges + dots into `CollabPanel`

**Files:**
- Modify: `client/src/components/Collab/CollabPanel.tsx`
- Test: `client/src/components/Collab/CollabPanel.test.tsx` (extend)

- [ ] **Step 1: Read current CollabPanel structure**

Inspect `H:/Personal/Tre/client/src/components/Collab/CollabPanel.tsx` (especially the `tabs` array and tab-button render in both desktop sidebar and mobile tab strip — both render `tab.label`).

- [ ] **Step 2: Extend the test (do NOT modify existing blocks)**

Append to `client/src/components/Collab/CollabPanel.test.tsx`:

```typescript
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('../../api/client', () => ({
  collabApi: {
    getUnread: vi.fn().mockResolvedValue({ chat: 2, notes: 0, polls: 5, stash: 0 }),
    getPresence: vi.fn().mockResolvedValue({ online: [42] }),
    markSeen: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('../../api/websocket', () => ({
  addListener: vi.fn(), removeListener: vi.fn(),
}));

describe('CollabPanel — badges + dots (3.1.0-beta.1)', () => {
  it('renders unread badges on tabs', async () => {
    const { default: CollabPanel } = await import('./CollabPanel');
    render(<CollabPanel tripId={1} tripMembers={[{ id: 42, username: 'alice' }]} />);
    await waitFor(() => expect(screen.getByTestId('collab-tab-badge-chat')).toHaveTextContent('2'));
    expect(screen.getByTestId('collab-tab-badge-polls')).toHaveTextContent('5');
    expect(screen.queryByTestId('collab-tab-badge-notes')).toBeNull();
  });

  it('renders an online dot on present member avatars', async () => {
    const { default: CollabPanel } = await import('./CollabPanel');
    render(<CollabPanel tripId={1} tripMembers={[{ id: 42, username: 'alice' }]} />);
    await waitFor(() => expect(screen.getByTestId('member-online-dot-42')).toBeInTheDocument());
  });
});
```

- [ ] **Step 3: Confirm fails**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Collab/CollabPanel.test.tsx`
Expected: new tests fail; existing tests still pass.

- [ ] **Step 4: Wire hooks + render**

Edit `client/src/components/Collab/CollabPanel.tsx`:

a) After existing component imports, add:

```typescript
import { useCollabPresence } from '../../hooks/useCollabPresence'
import { useCollabUnread } from '../../hooks/useCollabUnread'
```

b) Inside `CollabPanel`, after the existing `const features = ...`:

```typescript
  const presence = useCollabPresence(tripId)
  const { counts, markChannelSeen } = useCollabUnread(tripId)
```

c) For each tab button render site (both desktop and mobile blocks — both render `tab.label`), wrap the inner content with a badge:

```tsx
<>
  <tab.icon size={16} />
  <span>{tab.label}</span>
  {(['chat','notes','polls','stash'] as const).includes(tab.id as never)
    && counts[tab.id as 'chat'|'notes'|'polls'|'stash'] > 0 && (
      <span
        data-testid={`collab-tab-badge-${tab.id}`}
        style={{
          marginLeft: 6, minWidth: 18, height: 18, padding: '0 6px',
          borderRadius: 10, background: 'var(--accent, #ef4444)',
          color: 'white', fontSize: 11, fontWeight: 600,
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        }}
      >{counts[tab.id as 'chat'|'notes'|'polls'|'stash']}</span>
  )}
</>
```

d) On every tab-click handler, additionally call:

```typescript
if ((['chat','notes','polls','stash'] as const).includes(tab.id as never)) {
  markChannelSeen(tab.id as 'chat'|'notes'|'polls'|'stash')
}
```

Add a `useEffect` to mark the active tab seen on mount/change:

```typescript
  useEffect(() => {
    if ((['chat','notes','polls','stash'] as const).includes(mobileTab as never)) {
      markChannelSeen(mobileTab as 'chat'|'notes'|'polls'|'stash')
    }
  }, [mobileTab, markChannelSeen])
```

e) Render an online dot per member. If `tripMembers` are not yet visually rendered, add a small inline list near the panel header:

```tsx
{tripMembers.length > 0 && (
  <div style={{ display: 'flex', gap: 4, padding: '4px 8px' }}>
    {tripMembers.map(m => (
      <div key={m.id} style={{ position: 'relative', width: 28, height: 28 }}>
        <div
          aria-label={m.username}
          style={{
            width: 28, height: 28, borderRadius: '50%',
            background: 'var(--bg-elevated, #2a2a2a)',
            color: 'var(--text-primary)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 12, fontWeight: 600,
          }}
        >{m.username[0]?.toUpperCase()}</div>
        {presence.has(m.id) && (
          <span
            data-testid={`member-online-dot-${m.id}`}
            style={{
              position: 'absolute', bottom: -1, right: -1, width: 9, height: 9,
              borderRadius: '50%', background: '#22c55e',
              border: '2px solid var(--bg-card)',
            }}
          />
        )}
      </div>
    ))}
  </div>
)}
```

If avatars are already rendered elsewhere, just add the absolute-positioned dot span with the matching `data-testid`.

- [ ] **Step 5: Confirm pass**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Collab/CollabPanel.test.tsx`
Expected: all pass.

- [ ] **Step 6: Commit**

```
git add client/src/components/Collab/CollabPanel.tsx client/src/components/Collab/CollabPanel.test.tsx
git commit -m "feat(collab): wire unread badges and online dots into CollabPanel"
```

---

## Task 9: Bump version to `3.1.0-beta.1`

**Files:**
- Modify: `client/package.json`, `server/package.json`

- [ ] **Step 1: Bump versions**

Edit `client/package.json` line 3 to `"version": "3.1.0-beta.1",`
Edit `server/package.json` line 3 to `"version": "3.1.0-beta.1",`

- [ ] **Step 2: Run full server suite**

Run: `cd H:/Personal/Tre/server && npx vitest run`
Expected: all pass. Note any pre-existing unrelated failures in commit body.

- [ ] **Step 3: Run full client suite**

Run: `cd H:/Personal/Tre/client && npx vitest run`
Expected: all pass.

- [ ] **Step 4: Type-check both**

Run: `cd H:/Personal/Tre/server && npx tsc --noEmit && cd H:/Personal/Tre/client && npx tsc --noEmit`
Expected: 0 errors in both.

- [ ] **Step 5: Commit version bump**

```
git add client/package.json server/package.json
git commit -m "chore: bump version to 3.1.0-beta.1 [skip ci]"
```

---

## Self-Review

Before declaring this slice done:

1. `GET /api/trips/<id>/collab/unread` returns `{ chat, notes, polls, stash }`.
2. `POST /api/trips/<id>/collab/unread/chat/seen` returns 204; subsequent unread call returns chat=0.
3. Two browser windows on the same trip as different users show each other's green dot.
4. New chat messages bump the chat badge in real-time without refresh.
5. Clicking a tab clears that channel's badge immediately and persists across reload.
6. CI builds malekzie/trek docker image on `prod` push (existing workflow).

## Coverage check vs spec "Slice 1"

- Online dot per member → Tasks 3, 4, 6, 8 ✅
- Unread badge per tab → Tasks 1, 2, 4, 5, 7, 8 ✅
- "X new since you last opened" divider → Deferred to Slice 3 (lives inside chat list internals which Slice 3 also touches; avoids editing CollabChat twice).
- `collab_unread_cursor` table → Task 1 ✅
- REST endpoints → Task 4 ✅
- `presence:update` WS broadcast → Task 3 ✅
- Hooks → Tasks 6, 7 ✅
- Silent-degrade error handling → Tasks 6, 7 ✅
- Tests for SQL, derivation, idempotency, broadcast → Tasks 1, 2, 3, 4 ✅
