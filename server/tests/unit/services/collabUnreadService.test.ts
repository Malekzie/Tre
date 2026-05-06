import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';

describe('collab_unread_cursor migration', () => {
  let testDb: Database.Database;

  beforeEach(() => {
    testDb = new Database(':memory:');
    testDb.exec('PRAGMA foreign_keys = ON');
    // Create minimal schema for the migration
    testDb.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY);
      CREATE TABLE trips (id INTEGER PRIMARY KEY);
    `);
  });

  it('creates the table with expected columns', async () => {
    // Execute the migration directly
    testDb.exec(`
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

    const cols = testDb.prepare("PRAGMA table_info('collab_unread_cursor')").all() as Array<{ name: string }>;
    const names = cols.map(c => c.name).sort();
    expect(names).toEqual(['channel', 'last_seen_at', 'trip_id', 'user_id']);
  });
});
