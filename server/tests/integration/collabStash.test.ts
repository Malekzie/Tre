/**
 * Integration tests for POST /api/trips/:tripId/collab/stash/:stashId/promote
 * with the dayId+time itinerary plumbing introduced in Slice 2.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import type { Application } from 'express';

const { testDb, dbMock } = vi.hoisted(() => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  const mock = {
    db,
    closeDb: () => {},
    reinitialize: () => {},
    getPlaceWithTags: (placeId: number) => {
      const place: any = db.prepare(`SELECT p.*, c.name as category_name, c.color as category_color, c.icon as category_icon FROM places p LEFT JOIN categories c ON p.category_id = c.id WHERE p.id = ?`).get(placeId);
      if (!place) return null;
      const tags = db.prepare(`SELECT t.* FROM tags t JOIN place_tags pt ON t.id = pt.tag_id WHERE pt.place_id = ?`).all(placeId);
      return { ...place, category: place.category_id ? { id: place.category_id, name: place.category_name, color: place.category_color, icon: place.category_icon } : null, tags };
    },
    canAccessTrip: (tripId: any, userId: number) =>
      db.prepare(`SELECT t.id, t.user_id FROM trips t LEFT JOIN trip_members m ON m.trip_id = t.id AND m.user_id = ? WHERE t.id = ? AND (t.user_id = ? OR m.user_id IS NOT NULL)`).get(userId, tripId, userId),
    isOwner: (tripId: any, userId: number) =>
      !!db.prepare('SELECT id FROM trips WHERE id = ? AND user_id = ?').get(tripId, userId),
  };
  return { testDb: db, dbMock: mock };
});

vi.mock('../../src/db/database', () => dbMock);
vi.mock('../../src/config', () => ({
  JWT_SECRET: 'test-jwt-secret-for-trek-testing-only',
  ENCRYPTION_KEY: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6a7b8c9d0e1f2a3b4c5d6a7b8c9d0e1f2',
  updateJwtSecret: () => {},
}));

import { createApp } from '../../src/app';
import { createTables } from '../../src/db/schema';
import { runMigrations } from '../../src/db/migrations';
import { resetTestDb } from '../helpers/test-db';
import { createUser, createTrip } from '../helpers/factories';
import { authCookie } from '../helpers/auth';

let app: Application;

beforeAll(() => {
  createTables(testDb);
  runMigrations(testDb);
  app = createApp();
});

beforeEach(() => {
  resetTestDb(testDb);
});

afterAll(() => {
  testDb.close();
});

/** Helper: create a stash item directly in DB (avoids POST /stash which fetches link previews). */
function seedStashItem(tripId: number, userId: number, overrides: Partial<{ url: string; title: string; status: string; promoted_to: string; promoted_id: number | null }> = {}) {
  const result = testDb.prepare(`
    INSERT INTO collab_stash_items (trip_id, user_id, url, title, description, image_url, site_name, domain, kind, status, promoted_to, promoted_id)
    VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, 'place', ?, ?, ?)
  `).run(
    tripId,
    userId,
    overrides.url ?? 'https://maps.google.com/maps?q=Eiffel',
    overrides.title ?? 'Eiffel Tower',
    'Iconic Paris landmark',
    'maps.google.com',
    overrides.status ?? 'open',
    overrides.promoted_to ?? null,
    overrides.promoted_id ?? null,
  );
  return Number(result.lastInsertRowid);
}

describe('POST /api/trips/:tripId/collab/stash/:id/promote -- itinerary plumbing', () => {
  it('promotes a place AND creates a day_assignment when dayId is supplied', async () => {
    const { user } = createUser(testDb);
    const trip = createTrip(testDb, user.id, { title: 'Paris', start_date: '2026-06-01', end_date: '2026-06-03' });
    const day = testDb.prepare('SELECT id FROM days WHERE trip_id = ? ORDER BY day_number ASC LIMIT 1').get(trip.id) as { id: number };
    const stashId = seedStashItem(trip.id, user.id);

    const res = await request(app)
      .post(`/api/trips/${trip.id}/collab/stash/${stashId}/promote`)
      .set('Cookie', authCookie(user.id))
      .send({ kind: 'place', dayId: day.id });

    expect(res.status).toBe(200);
    expect(res.body.assignment).toBeTruthy();
    expect(res.body.assignment.id).toBeGreaterThan(0);
    expect(res.body.assignment.place_id).toBeGreaterThan(0);
    expect(res.body.assignment.day_id).toBe(day.id);

    const row = testDb.prepare('SELECT * FROM day_assignments WHERE id = ?').get(res.body.assignment.id) as { day_id: number; place_id: number } | undefined;
    expect(row).toBeDefined();
    expect(row!.day_id).toBe(day.id);
    expect(row!.place_id).toBe(res.body.assignment.place_id);
  });

  it('returns 400 when dayId belongs to a different trip', async () => {
    const { user } = createUser(testDb);
    const tripA = createTrip(testDb, user.id, { title: 'Trip A', start_date: '2026-06-01', end_date: '2026-06-02' });
    const tripB = createTrip(testDb, user.id, { title: 'Trip B', start_date: '2026-07-01', end_date: '2026-07-02' });
    const otherDay = testDb.prepare('SELECT id FROM days WHERE trip_id = ? ORDER BY day_number ASC LIMIT 1').get(tripB.id) as { id: number };
    const stashId = seedStashItem(tripA.id, user.id);

    const res = await request(app)
      .post(`/api/trips/${tripA.id}/collab/stash/${stashId}/promote`)
      .set('Cookie', authCookie(user.id))
      .send({ kind: 'place', dayId: otherDay.id });

    expect(res.status).toBe(400);
  });

  it('preserves legacy behavior -- no dayId returns 200 with no assignment', async () => {
    const { user } = createUser(testDb);
    const trip = createTrip(testDb, user.id, { title: 'Tokyo', start_date: '2026-08-01', end_date: '2026-08-02' });
    const stashId = seedStashItem(trip.id, user.id);

    const res = await request(app)
      .post(`/api/trips/${trip.id}/collab/stash/${stashId}/promote`)
      .set('Cookie', authCookie(user.id))
      .send({ kind: 'place' });

    expect(res.status).toBe(200);
    expect(res.body.promoted_id).toBeGreaterThan(0);
    // assignment should be null/absent when no dayId was given
    expect(res.body.assignment ?? null).toBeNull();
  });

  it('reuses an already-promoted place and creates a second assignment on a different day', async () => {
    const { user } = createUser(testDb);
    const trip = createTrip(testDb, user.id, { title: 'Rome', start_date: '2026-09-01', end_date: '2026-09-03' });
    const days = testDb.prepare('SELECT id FROM days WHERE trip_id = ? ORDER BY day_number ASC').all(trip.id) as { id: number }[];
    const day1 = days[0];
    const day2 = days[1];
    const stashId = seedStashItem(trip.id, user.id);

    const first = await request(app)
      .post(`/api/trips/${trip.id}/collab/stash/${stashId}/promote`)
      .set('Cookie', authCookie(user.id))
      .send({ kind: 'place', dayId: day1.id });

    expect(first.status).toBe(200);
    expect(first.body.promoted_id).toBeGreaterThan(0);
    expect(first.body.assignment).toBeTruthy();

    const second = await request(app)
      .post(`/api/trips/${trip.id}/collab/stash/${stashId}/promote`)
      .set('Cookie', authCookie(user.id))
      .send({ kind: 'place', dayId: day2.id });

    expect(second.status).toBe(200);
    expect(second.body.reused).toBe(true);
    expect(second.body.promoted_id).toBe(first.body.promoted_id);
    expect(second.body.assignment).toBeTruthy();
    expect(second.body.assignment.day_id).toBe(day2.id);
    expect(second.body.assignment.place_id).toBe(first.body.promoted_id);

    const rows = testDb.prepare('SELECT id, day_id, place_id FROM day_assignments WHERE place_id = ? ORDER BY day_id ASC').all(first.body.promoted_id) as { id: number; day_id: number; place_id: number }[];
    expect(rows).toHaveLength(2);
    const dayIds = rows.map(r => r.day_id).sort((a, b) => a - b);
    expect(dayIds).toEqual([day1.id, day2.id].sort((a, b) => a - b));
  });
});
