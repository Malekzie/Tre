import { db } from '../db/database';
import { fetchLinkPreview } from './collabService';
import { createPlace } from './placeService';
import { createTag } from './tagService';
import { createAssignment, dayExists } from './assignmentService';

export type StashStatus = 'open' | 'promoted' | 'archived';
export type StashKind = 'place' | 'lodging' | 'restaurant' | 'activity' | 'other';
export const PROMOTE_KINDS = ['place', 'lodging', 'note'] as const;
export type PromoteKind = (typeof PROMOTE_KINDS)[number];

interface StashRow {
  id: number;
  trip_id: number;
  user_id: number;
  url: string;
  title: string | null;
  description: string | null;
  image_url: string | null;
  site_name: string | null;
  domain: string | null;
  kind: string | null;
  status: StashStatus;
  promoted_to: string | null;
  promoted_id: number | null;
  created_at: string;
  username: string;
  avatar: string | null;
}

interface ReactionRow {
  stash_id: number;
  emoji: string;
  user_id: number;
  username: string;
  avatar: string | null;
}

function avatarUrl(row: { avatar: string | null }): string | null {
  return row.avatar ? `/uploads/avatars/${row.avatar}` : null;
}

function classifyByDomain(domain: string | null, url: string): StashKind {
  if (!domain) return 'other';
  const d = domain.toLowerCase();
  if (/(airbnb|booking\.com|hotels\.com|vrbo|expedia|marriott|hilton|hyatt|ihg|holidayinn|bestwestern|accentinns|ramada|wyndham|choicehotels|trivago|kayak|agoda)/.test(d)) return 'lodging';
  if (/(maps\.google|maps\.apple|maps\.app\.goo\.gl|goo\.gl)/.test(d)) return 'place';
  if (/(opentable|resy|yelp|tripadvisor|zomato)/.test(d)) return 'restaurant';
  if (/(viator|getyourguide|klook|tiqets)/.test(d)) return 'activity';
  if (/maps/.test(url)) return 'place';
  return 'other';
}

function shapeItem(row: StashRow, reactions: ReactionRow[]) {
  const grouped: Record<string, { emoji: string; users: { id: number; username: string; avatar: string | null }[]; count: number }> = {};
  for (const r of reactions.filter(x => x.stash_id === row.id)) {
    if (!grouped[r.emoji]) grouped[r.emoji] = { emoji: r.emoji, users: [], count: 0 };
    grouped[r.emoji].users.push({ id: r.user_id, username: r.username, avatar: r.avatar });
    grouped[r.emoji].count++;
  }
  return {
    id: row.id,
    trip_id: row.trip_id,
    user_id: row.user_id,
    url: row.url,
    title: row.title,
    description: row.description,
    image_url: row.image_url,
    site_name: row.site_name,
    domain: row.domain,
    kind: row.kind,
    status: row.status,
    promoted_to: row.promoted_to,
    promoted_id: row.promoted_id,
    created_at: row.created_at,
    author: { id: row.user_id, username: row.username, avatar: row.avatar, avatar_url: avatarUrl(row) },
    reactions: Object.values(grouped),
  };
}

export function listStash(tripId: string | number) {
  const rows = db.prepare(`
    SELECT s.*, u.username, u.avatar
    FROM collab_stash_items s
    JOIN users u ON s.user_id = u.id
    WHERE s.trip_id = ?
    ORDER BY (s.status = 'archived') ASC, s.created_at DESC
  `).all(tripId) as StashRow[];

  if (rows.length === 0) return [];

  const ids = rows.map(r => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const reactions = db.prepare(`
    SELECT r.stash_id, r.emoji, r.user_id, u.username, u.avatar
    FROM collab_stash_reactions r
    JOIN users u ON r.user_id = u.id
    WHERE r.stash_id IN (${placeholders})
  `).all(...ids) as ReactionRow[];

  return rows.map(row => shapeItem(row, reactions));
}

export function getStashItem(tripId: string | number, id: string | number) {
  const row = db.prepare(`
    SELECT s.*, u.username, u.avatar
    FROM collab_stash_items s
    JOIN users u ON s.user_id = u.id
    WHERE s.id = ? AND s.trip_id = ?
  `).get(id, tripId) as StashRow | undefined;
  if (!row) return null;
  const reactions = db.prepare(`
    SELECT r.stash_id, r.emoji, r.user_id, u.username, u.avatar
    FROM collab_stash_reactions r
    JOIN users u ON r.user_id = u.id
    WHERE r.stash_id = ?
  `).all(id) as ReactionRow[];
  return shapeItem(row, reactions);
}

export async function createStashItem(tripId: string | number, userId: number, url: string) {
  let domain: string | null = null;
  try { domain = new URL(url).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
  const kind = classifyByDomain(domain, url);

  let preview: { title: string | null; description: string | null; image: string | null; site_name?: string | null } = {
    title: null, description: null, image: null,
  };
  try {
    const fetched = await fetchLinkPreview(url);
    preview = {
      title: fetched.title || null,
      description: fetched.description || null,
      image: fetched.image || null,
      site_name: (fetched as { site_name?: string | null }).site_name || null,
    };
  } catch { /* metadata is optional */ }

  const result = db.prepare(`
    INSERT INTO collab_stash_items (trip_id, user_id, url, title, description, image_url, site_name, domain, kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(tripId, userId, url, preview.title, preview.description, preview.image, preview.site_name, domain, kind);

  return getStashItem(tripId, result.lastInsertRowid as number);
}

export function updateStashStatus(tripId: string | number, id: string | number, status: StashStatus) {
  const found = db.prepare('SELECT id FROM collab_stash_items WHERE id = ? AND trip_id = ?').get(id, tripId);
  if (!found) return null;
  db.prepare('UPDATE collab_stash_items SET status = ? WHERE id = ?').run(status, id);
  return getStashItem(tripId, id);
}

export function deleteStashItem(tripId: string | number, id: string | number): boolean {
  const found = db.prepare('SELECT id FROM collab_stash_items WHERE id = ? AND trip_id = ?').get(id, tripId);
  if (!found) return false;
  db.prepare('DELETE FROM collab_stash_items WHERE id = ?').run(id);
  return true;
}

export function toggleStashReaction(tripId: string | number, stashId: string | number, userId: number, emoji: string) {
  const item = db.prepare('SELECT id FROM collab_stash_items WHERE id = ? AND trip_id = ?').get(stashId, tripId);
  if (!item) return null;
  const existing = db.prepare('SELECT id FROM collab_stash_reactions WHERE stash_id = ? AND user_id = ? AND emoji = ?').get(stashId, userId, emoji) as { id: number } | undefined;
  if (existing) {
    db.prepare('DELETE FROM collab_stash_reactions WHERE id = ?').run(existing.id);
  } else {
    db.prepare('INSERT INTO collab_stash_reactions (stash_id, user_id, emoji) VALUES (?, ?, ?)').run(stashId, userId, emoji);
  }
  return getStashItem(tripId, stashId);
}

function ensureLodgingTagId(userId: number): number | null {
  const existing = db.prepare(
    "SELECT id FROM tags WHERE user_id = ? AND (LOWER(name) = 'lodging' OR LOWER(name) = 'hotel') ORDER BY id ASC LIMIT 1"
  ).get(userId) as { id: number } | undefined;
  if (existing) return existing.id;
  try {
    const tag = createTag(userId, 'Lodging', '#10b981');
    return tag?.id || null;
  } catch {
    return null;
  }
}

export interface PromoteOpts { dayId?: number | string; time?: string | null; }

export interface PromoteResult {
  error?: 'not_found' | 'invalid_day' | 'already_handled';
  reused?: boolean;
  item?: ReturnType<typeof getStashItem>;
  promoted_to?: string;
  promoted_id?: number | null;
  assignment?: any;
}

export function promoteStashItem(
  tripId: string | number,
  id: string | number,
  userId: number,
  kind: PromoteKind,
  opts: PromoteOpts = {},
): PromoteResult {
  const item = getStashItem(tripId, id);
  if (!item) return { error: 'not_found' as const };

  const wantsAssignment =
    (kind === 'place' || kind === 'lodging') &&
    opts.dayId !== undefined && opts.dayId !== null;

  if (wantsAssignment && !dayExists(opts.dayId as number | string, tripId)) {
    return { error: 'invalid_day' as const };
  }

  // Idempotent reuse path: stash already promoted to a place — allow attaching to a new day.
  if (item.status === 'promoted' && item.promoted_to === 'place' && item.promoted_id) {
    if (!wantsAssignment) return { error: 'already_handled' as const };
    let assignment: any = null;
    db.transaction(() => {
      assignment = createAssignment(opts.dayId as number | string, item.promoted_id as number, null);
      if (assignment && opts.time) {
        db.prepare('UPDATE day_assignments SET assignment_time = ? WHERE id = ?')
          .run(opts.time, assignment.id);
        assignment.assignment_time = opts.time;
      }
    })();
    return {
      reused: true as const,
      item,
      promoted_to: 'place',
      promoted_id: item.promoted_id,
      assignment,
    };
  }

  if (item.status !== 'open') return { error: 'already_handled' as const };

  const title = item.title || item.domain || 'Saved link';
  let promotedId: number | null = null;
  let promotedTo: string = kind;
  let assignment: any = null;

  db.transaction(() => {
    if (kind === 'place' || kind === 'lodging') {
      const tags: number[] = [];
      if (kind === 'lodging') {
        const tagId = ensureLodgingTagId(userId);
        if (tagId) tags.push(tagId);
      }
      const place = createPlace(String(tripId), {
        name: title,
        website: item.url,
        notes: item.description || undefined,
        image_url: item.image_url || undefined,
        tags,
      });
      promotedId = place?.id ?? null;
      promotedTo = 'place';
      if (wantsAssignment && promotedId) {
        assignment = createAssignment(opts.dayId as number | string, promotedId, null);
        if (assignment && opts.time) {
          db.prepare('UPDATE day_assignments SET assignment_time = ? WHERE id = ?')
            .run(opts.time, assignment.id);
          assignment.assignment_time = opts.time;
        }
      }
    } else if (kind === 'note') {
      const result = db.prepare(
        'INSERT INTO collab_notes (trip_id, user_id, title, content, category, color, website) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(tripId, userId, title, item.description || '', 'General', null, item.url);
      promotedId = Number(result.lastInsertRowid);
    }

    db.prepare(
      "UPDATE collab_stash_items SET status = 'promoted', promoted_to = ?, promoted_id = ? WHERE id = ?"
    ).run(promotedTo, promotedId, id);
  })();

  return {
    reused: false as const,
    item: { ...item, status: 'promoted' as const, promoted_to: promotedTo, promoted_id: promotedId },
    promoted_to: promotedTo,
    promoted_id: promotedId,
    assignment,
  };
}

