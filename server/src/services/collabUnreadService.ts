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
  stash: { table: 'collab_stash_items', tsCol: 'created_at' },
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
