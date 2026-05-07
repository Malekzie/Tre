# Trek 3.1.0 - Slice 2: Stash to Itinerary

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `3.1.0-beta.2` - let users drag a stash card onto a day in DayPlanSidebar to create the place AND assign it in one motion, plus surface an "Added to itinerary" indicator on the stash card. No new schema; extend the existing `promoteStashItem` service + `/stash/:id/promote` route.

**Architecture:** `promoteStashItem(tripId, id, userId, kind, opts?)` gains `opts: { dayId?, time? }`. When provided, it wraps `createPlace` + `createAssignment` (+ optional `assignment_time` UPDATE) inside a single `db.transaction(...)` block. The existing route accepts the new body fields. Client adds drag-out handlers to `CollabStash` cards and detects a new `kind: 'stash'` payload in `DayPlanSidebar` drop handler. Stash cards consult assignment data from the trip store to show the new "Added to itinerary" indicator.

**Tech Stack:** better-sqlite3, Express, native ws, React 18 + Zustand, Vitest + supertest (server), Vitest + @testing-library/react (client), Playwright (E2E).

> **PLAN-WIDE NOTE:** Code fences in this document use tildes (~~~) instead of triple backticks because of an authoring constraint. Treat tilde fences as ordinary code blocks.

---

## File Structure

**Server - modify:** `services/collabStashService.ts`, `routes/collab.ts`
**Server - test:** `tests/unit/services/collabStashService.test.ts` (create or extend), `tests/integration/collabStash.test.ts` (create or extend)

**Client - modify:** `api/client.ts`, `components/Collab/CollabStash.tsx`, `components/Planner/DayPlanSidebar.tsx`
**Client - test:** `components/Collab/CollabStash.test.tsx` (create or extend), extend `components/Planner/DayPlanSidebar.test.tsx`

**Version bump:** `client/package.json`, `server/package.json` -> `3.1.0-beta.2`

---

## Task 1: Extend promoteStashItem signature

**Files:**
- Modify: `server/src/services/collabStashService.ts`
- Test: `server/tests/unit/services/collabStashService.test.ts` (create if missing)

- [ ] **Step 1: Write the failing test**

Create or extend `server/tests/unit/services/collabStashService.test.ts`. Set up an in-memory db with `users`, `trips`, `places`, `categories`, `days`, `day_assignments`, `place_tags`, `tags`, `collab_stash_items`, `collab_notes` tables. Mock `../db/database` and `./collabService` (stub `fetchLinkPreview` to a no-op).

Add a `describe('promoteStashItem with day assignment')` block with cases:

1. `promoteStashItem(tripId, stashId, userId, 'place', { dayId })` creates a place AND a day_assignment row referencing that place + day, sets `status='promoted'`, returns an object with `assignment` populated.
2. Same call with `{ dayId, time: '14:30' }` sets `assignment_time = '14:30'` on the new row.
3. `promoteStashItem(...)` without `opts` (the existing 4-argument call) still works exactly as before - no assignment, returned object has no `assignment` field (or it is null).
4. When `dayId` is provided but the day does not belong to `tripId`, the function returns `{ error: 'invalid_day' }` and the place is NOT created (transaction rollback).
5. Re-promoting an already-promoted stash with a new `dayId` reuses the existing `promoted_id`, does not create a new place, but DOES create a new `day_assignments` row pointing the existing place at the new day. Returned object has `reused: true`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/unit/services/collabStashService.test.ts`
Expected: FAIL - opts param not accepted.

- [ ] **Step 3: Update the service**

In `server/src/services/collabStashService.ts`:

a. Add an import at the top of the file:

~~~typescript
import { createAssignment, dayExists } from './assignmentService';
~~~

b. Define an exported `PromoteOpts` type and replace the existing `promoteStashItem` function. Reference implementation:

~~~typescript
export interface PromoteOpts { dayId?: number | string; time?: string | null; }

export function promoteStashItem(
  tripId: string | number,
  id: string | number,
  userId: number,
  kind: PromoteKind,
  opts: PromoteOpts = {},
) {
  const item = getStashItem(tripId, id);
  if (!item) return { error: 'not_found' as const };

  const wantsAssignment =
    (kind === 'place' || kind === 'lodging') &&
    opts.dayId !== undefined && opts.dayId !== null;

  if (wantsAssignment && !dayExists(opts.dayId as number | string, tripId)) {
    return { error: 'invalid_day' as const };
  }

  // Idempotent reuse path
  if (item.status === 'promoted' && item.promoted_to === 'place' && item.promoted_id) {
    if (!wantsAssignment) return { error: 'already_handled' as const };
    let assignment: any = null;
    db.transaction(() => {
      assignment = createAssignment(opts.dayId as number | string, item.promoted_id as number, null);
      if (assignment && opts.time) {
        db.prepare('UPDATE day_assignments SET assignment_time = ? WHERE id = ?')
          .run(opts.time, assignment.id);
      }
    })();
    return {
      reused: true as const,
      item: getStashItem(tripId, id),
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
        }
      }
    } else if (kind === 'note') {
      const result = db.prepare(
        'INSERT INTO collab_notes (trip_id, user_id, title, content, category, color, website) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(tripId, userId, title, item.description || '', 'General', null, item.url);
      promotedId = Number(result.lastInsertRowid);
    }

    db.prepare(
      'UPDATE collab_stash_items SET status = "promoted", promoted_to = ?, promoted_id = ? WHERE id = ?'
    ).run(promotedTo, promotedId, id);
  })();

  return {
    item: getStashItem(tripId, id),
    promoted_to: promotedTo,
    promoted_id: promotedId,
    assignment,
  };
}
~~~

c. Keep `ensureLodgingTagId` and earlier helpers unchanged.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/unit/services/collabStashService.test.ts`
Expected: 5 new tests pass.

- [ ] **Step 5: Run full server suite (regression)**

Run: `cd H:/Personal/Tre/server && npx vitest run --reporter=dot 2>&1 | tail -15`
Expected: all green. Existing 4-arg callers of `promoteStashItem` are unaffected because `opts` defaults to `{}`.

- [ ] **Step 6: Commit**

~~~bash
git add server/src/services/collabStashService.ts server/tests/unit/services/collabStashService.test.ts
git commit -m "feat(collab): promoteStashItem accepts dayId+time opts"
~~~

---

## Task 2: Surface dayId+time in the promote route

**Files:**
- Modify: `server/src/routes/collab.ts`
- Test: `server/tests/integration/collabStash.test.ts` (create or extend)

- [ ] **Step 1: Write the failing integration test**

Create or extend `server/tests/integration/collabStash.test.ts`. Use the existing supertest harness (look at `server/tests/integration/collabUnread.test.ts` for the harness pattern: spin up Express app, seed user + trip + day, hit endpoints with auth cookie). Cases:

1. POST /trips/:id/collab/stash/:stashId/promote with body `{ kind: "place", dayId: <validId> }` returns 200 with `assignment` populated and verifies a new `day_assignments` row exists.
2. POST with `{ kind: "place", dayId: <id-from-other-trip> }` returns 400 with `invalid_day` error code OR a 400 generic error message (assert status 400; do not depend on exact wording).
3. POST with `{ kind: "place" }` (no dayId) still returns 200 with `assignment` null/absent.
4. POST a second time with a different `dayId` after a successful promote returns 200 with `reused: true`, no new place row, but a new assignment row.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/integration/collabStash.test.ts`
Expected: FAIL on (1) and (2) - dayId not yet accepted.

- [ ] **Step 3: Update the route**

In `server/src/routes/collab.ts`, replace the body of the `/stash/:id/promote` handler:

~~~typescript
router.post('/stash/:id/promote', authenticate, (req: Request, res: Response) => {
  const authReq = req as AuthRequest;
  const { tripId, id } = req.params;
  const { kind, dayId, time } = req.body;
  const access = verifyTripAccess(tripId, authReq.user.id);
  if (!access) return res.status(404).json({ error: 'Trip not found' });
  if (!checkPermission('collab_edit', authReq.user.role, access.user_id, authReq.user.id, access.user_id !== authReq.user.id))
    return res.status(403).json({ error: 'No permission' });

  if (!['place', 'lodging', 'note'].includes(kind))
    return res.status(400).json({ error: 'kind must be place, lodging, or note' });

  if (dayId !== undefined && dayId !== null && (typeof dayId !== 'number' || !Number.isInteger(dayId) || dayId <= 0))
    return res.status(400).json({ error: 'dayId must be a positive integer' });

  if (time !== undefined && time !== null && typeof time !== 'string')
    return res.status(400).json({ error: 'time must be a string in HH:MM format' });

  const result = stashService.promoteStashItem(
    tripId,
    id,
    authReq.user.id,
    kind as 'place' | 'lodging' | 'note',
    { dayId, time },
  );
  if (result.error === 'not_found') return res.status(404).json({ error: 'Stash item not found' });
  if (result.error === 'invalid_day') return res.status(400).json({ error: 'dayId does not belong to this trip' });
  if (result.error === 'already_handled') return res.status(409).json({ error: 'Item already promoted or archived' });

  res.json({
    item: result.item,
    promoted_to: result.promoted_to,
    promoted_id: result.promoted_id,
    assignment: result.assignment ?? null,
    reused: (result as any).reused === true,
  });
  broadcast(tripId, 'collab:stash:updated', { item: result.item });
  if (result.assignment) {
    broadcast(tripId, 'collab:assignment:created', { assignment: result.assignment });
  }
});
~~~

- [ ] **Step 4: Run integration tests**

Run: `cd H:/Personal/Tre/server && npx vitest run tests/integration/collabStash.test.ts`
Expected: 4 cases pass.

- [ ] **Step 5: Run full server suite**

Run: `cd H:/Personal/Tre/server && npx vitest run --reporter=dot 2>&1 | tail -15`
Expected: all green.

- [ ] **Step 6: Commit**

~~~bash
git add server/src/routes/collab.ts server/tests/integration/collabStash.test.ts
git commit -m "feat(collab): /stash/:id/promote accepts dayId+time"
~~~

---

## Task 3: Client API client - extend promoteStash

**Files:**
- Modify: `client/src/api/client.ts`

- [ ] **Step 1: Locate the existing promote method**

Run: `grep -n "stash.*promote\|promoteStash" H:/Personal/Tre/client/src/api/client.ts | head -10`
Identify the existing method (under `collabApi.stash` or similar). Read the surrounding ~10 lines to learn the calling convention.

- [ ] **Step 2: Extend the method**

Update the method to accept an optional second arg `opts: { dayId?: number; time?: string }`. Pass `dayId` and `time` through into the POST body alongside `kind`. Reference shape:

~~~typescript
promote: async (
  tripId: number | string,
  stashId: number | string,
  body: { kind: "place" | "lodging" | "note"; dayId?: number; time?: string },
) => {
  const r = await apiClient.post(`/trips/${tripId}/collab/stash/${stashId}/promote`, body);
  return r.data as {
    item: any;
    promoted_to: string;
    promoted_id: number | null;
    assignment: any | null;
    reused: boolean;
  };
},
~~~

(Adjust to match the existing parameter shape - if the current method takes `(tripId, stashId, kind)` directly, change to take a body object so we can carry the new fields.)

- [ ] **Step 3: Typecheck**

Run: `cd H:/Personal/Tre/client && npx tsc --noEmit 2>&1 | head -30`
Expected: no errors. Existing call sites must be updated if the signature changed (only the CollabStash card calls it today).

- [ ] **Step 4: Commit**

~~~bash
git add client/src/api/client.ts
git commit -m "feat(collab): client API promote accepts dayId+time"
~~~

---

## Task 4: CollabStash card - drag handlers + indicator

**Files:**
- Modify: `client/src/components/Collab/CollabStash.tsx`
- Test: `client/src/components/Collab/CollabStash.test.tsx` (create or extend)

- [ ] **Step 1: Write the failing test**

Create or extend `client/src/components/Collab/CollabStash.test.tsx`. Mock the api client and trip store. Cases:

1. A stash item with `status: "open"` renders with `draggable="true"` on the card root element.
2. Calling `dispatchEvent(new DragEvent("dragstart", ...))` (or simulating `onDragStart`) sets `window.__dragData` to an object with `kind: "stash"` and the stash id.
3. A stash item with `status: "promoted"`, `promoted_to: "place"`, `promoted_id: 42`, and the trip store reporting place 42 has at least one assignment renders an "Added to itinerary" pill.
4. Same as (3) but the trip store reports place 42 has zero assignments - renders "In places" instead, with hint text about dragging to a day.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Collab/CollabStash.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Update CollabStash.tsx**

a. Read the current component once. Find where individual stash card JSX is rendered (likely a `.map(item => (...))`).

b. Add to each card root element: `draggable={item.status === "open" || item.promoted_to === "place"}` plus `onDragStart` and `onDragEnd` handlers:

~~~tsx
const handleDragStart = (item: any) => (e: React.DragEvent) => {
  window.__dragData = {
    kind: "stash",
    stashId: item.id,
    title: item.title || item.domain || "Saved link",
    linkUrl: item.url,
    promotedPlaceId: item.promoted_id ?? null,
  } as any;
  e.dataTransfer.effectAllowed = "copy";
};

const handleDragEnd = () => {
  window.__dragData = null;
};
~~~

c. Add the indicator pill below the card body. It uses a selector from the trip store to look up assignments for `promoted_id`. Pseudo-pattern:

~~~tsx
const assignmentsByPlace = useTripStore(s => s.assignmentsByPlace) ?? {};
const isInItinerary = item.promoted_id != null && (assignmentsByPlace[item.promoted_id]?.length ?? 0) > 0;
const placeName = item.promoted_id != null ? (placesById[item.promoted_id]?.name ?? null) : null;

{item.status === "promoted" && item.promoted_to === "place" && (
  isInItinerary ? (
    <span className="text-xs px-2 py-0.5 rounded" style={{ background: "var(--bg-success-soft)", color: "var(--text-success)" }}>
      {t("collab.stash.addedToItinerary") || "Added to itinerary"}{placeName ? ` - ${placeName}` : ""}
    </span>
  ) : (
    <span className="text-xs px-2 py-0.5 rounded" style={{ background: "var(--bg-card)", color: "var(--text-muted)" }}>
      {t("collab.stash.inPlacesDragHint") || "In places - drag to a day to add to itinerary"}
    </span>
  )
)}
~~~

> Implementer note: if `assignmentsByPlace` and `placesById` selectors do not exist on the trip store, build them inline from `useTripStore(s => s.places)` and `useTripStore(s => s.assignments)` using `useMemo`. Read the store shape first (`client/src/store/tripStore.ts`).

- [ ] **Step 4: Run test**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Collab/CollabStash.test.tsx`
Expected: 4 new tests pass.

- [ ] **Step 5: Commit**

~~~bash
git add client/src/components/Collab/CollabStash.tsx client/src/components/Collab/CollabStash.test.tsx
git commit -m "feat(collab): stash card drag handlers + in-itinerary indicator"
~~~

---

## Task 5: DayPlanSidebar - detect stash drag payload

**Files:**
- Modify: `client/src/components/Planner/DayPlanSidebar.tsx`
- Test: `client/src/components/Planner/DayPlanSidebar.test.tsx` (extend)

- [ ] **Step 1: Locate the drop handler**

Open `client/src/components/Planner/DayPlanSidebar.tsx`. Search for `getDragData` (around line 300) and the day-drop handler (around line 902). Note the existing `DragDataPayload` interface at the top of the file (line 2): `{ placeId?, assignmentId?, noteId?, reservationId?, fromDayId?, phase? }`. We are adding a new optional shape: `{ kind?: "stash"; stashId?: number | string; title?: string; linkUrl?: string; promotedPlaceId?: number | null }`.

- [ ] **Step 2: Update the type declaration**

Replace the `DragDataPayload` interface with:

~~~typescript
interface DragDataPayload {
  placeId?: string;
  assignmentId?: string;
  noteId?: string;
  reservationId?: string;
  fromDayId?: string;
  phase?: "single" | "start" | "middle" | "end";
  kind?: "stash";
  stashId?: number | string;
  title?: string;
  linkUrl?: string;
  promotedPlaceId?: number | null;
}
~~~

- [ ] **Step 3: Write the failing test**

In `client/src/components/Planner/DayPlanSidebar.test.tsx`, mock `collabApi.stash.promote` (or whatever the API method is named after Task 3). Render the sidebar with one day. Simulate a drop on that day with `window.__dragData = { kind: "stash", stashId: 7, title: "Hotel X", linkUrl: "https://..." }`. Assert the api method is called with `{ kind: "place", dayId: <thatDayId> }`. Add a second case: when `promotedPlaceId` is set on `__dragData`, the call uses the same body but the API now returns `reused: true` (mock) and the test verifies a "Added to <day>" toast is shown rather than "New place created".

If toast assertion is hard, just assert the api call shape - skip the toast assertion in this test layer and rely on a smaller toast unit test elsewhere.

- [ ] **Step 4: Run test to verify it fails**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Planner/DayPlanSidebar.test.tsx`
Expected: FAIL - drop does not trigger the promote call.

- [ ] **Step 5: Wire the drop handler**

In the day-drop handler (around line 902, `handleDrop` or similar), at the very top - before the existing `placeId/assignmentId/noteId/reservationId` switch - add:

~~~typescript
const drag = window.__dragData;
if (drag && drag.kind === "stash" && drag.stashId != null) {
  e.preventDefault();
  e.stopPropagation();
  window.__dragData = null;
  const body = { kind: "place" as const, dayId: Number(dayId) };
  collabApi.stash.promote(tripId, drag.stashId, body)
    .then(res => {
      const verb = res.reused ? t("collab.stash.toast.assignedToDay") : t("collab.stash.toast.newPlaceCreated");
      toast.success(verb || (res.reused ? "Added to day" : "Place created"));
      // Refresh trip data so the new place + assignment appear
      tripActions.refreshTrip(tripId).catch(() => { /* refresh is best-effort */ });
    })
    .catch((err: unknown) => toast.error(err instanceof Error ? err.message : t("common.unknownError")));
  setDraggingId(null); setDropTargetKey(null); dragDataRef.current = null;
  return;
}
~~~

(Adjust `tripActions.refreshTrip` to whatever method the trip store exposes for a full refetch. If a granular method exists - e.g. `addPlaceLocally` + `addAssignmentLocally` - prefer that. Inspect the store first.)

- [ ] **Step 6: Run test**

Run: `cd H:/Personal/Tre/client && npx vitest run src/components/Planner/DayPlanSidebar.test.tsx`
Expected: new tests pass.

- [ ] **Step 7: Run full client suite**

Run: `cd H:/Personal/Tre/client && npx vitest run --reporter=dot 2>&1 | tail -15`
Expected: all green.

- [ ] **Step 8: Commit**

~~~bash
git add client/src/components/Planner/DayPlanSidebar.tsx client/src/components/Planner/DayPlanSidebar.test.tsx
git commit -m "feat(collab): DayPlanSidebar accepts stash drag drops"
~~~

---

## Task 6: i18n strings

**Files:**
- Modify: `client/src/i18n/translations/en.ts` (and other locales as you discover them)

- [ ] **Step 1: Add English keys**

Open `client/src/i18n/translations/en.ts`. Find the `collab.stash` block. Add (or merge into) keys:

~~~typescript
"collab.stash.addedToItinerary": "Added to itinerary",
"collab.stash.inPlacesDragHint": "In places - drag to a day",
"collab.stash.toast.newPlaceCreated": "Place created and added to day",
"collab.stash.toast.assignedToDay": "Added to day",
~~~

If the file uses nested objects rather than dot-paths, mirror that style.

- [ ] **Step 2: Run client typecheck**

Run: `cd H:/Personal/Tre/client && npx tsc --noEmit 2>&1 | head -10`
Expected: no errors.

- [ ] **Step 3: Commit**

~~~bash
git add client/src/i18n/translations/en.ts
git commit -m "feat(collab): i18n strings for stash drag-to-day"
~~~

> Other locales can be backfilled in a follow-up commit; English is the only one strictly required for the slice to ship.

---

## Task 7: Version bump to 3.1.0-beta.2

**Files:**
- Modify: `client/package.json`, `server/package.json`, `client/src/version.ts` (if present)

- [ ] **Step 1: Find current version**

Run: `grep "\"version\"" H:/Personal/Tre/client/package.json H:/Personal/Tre/server/package.json`
Expected: both at `3.1.0-beta.1`.

- [ ] **Step 2: Update both package.json files**

Set `"version": "3.1.0-beta.2"` in both files.

- [ ] **Step 3: Update version.ts if present**

Run: `find H:/Personal/Tre/client/src -name "version.ts" -maxdepth 3`
If found, set its exported version constant to `3.1.0-beta.2`.

- [ ] **Step 4: Smoke run both suites**

Run: `cd H:/Personal/Tre/server && npx vitest run --reporter=dot 2>&1 | tail -5`
Expected: green.

Run: `cd H:/Personal/Tre/client && npx vitest run --reporter=dot 2>&1 | tail -5`
Expected: green.

- [ ] **Step 5: Commit**

~~~bash
git add client/package.json server/package.json
git commit -m "chore: bump version to 3.1.0-beta.2 [skip ci]"
~~~

---

## Task 8: End-to-end smoke

**Files:** none - manual verification.

- [ ] **Step 1: Boot the stack**

Run: `cd H:/Personal/Tre && docker-compose up --build 2>&1 | head -40`
Expected: server starts; no migrations to run for this slice.

- [ ] **Step 2: Open the app**

Open the app in a browser, log in, open a trip.

- [ ] **Step 3: Add a stash item**

Open the Collab tab, paste a place URL into the stash input (e.g. a Google Maps share link). Item appears as a card with "open" status.

- [ ] **Step 4: Drag-to-day**

Drag the stash card onto a specific day in the Day Plan sidebar.
Expected:
- Toast appears: "Place created and added to day"
- The day-timeline shows a new assignment for that place
- The stash card now shows a green pill "Added to itinerary - <place name>"

- [ ] **Step 5: Drag-again to a different day**

Drag the same (now-promoted) stash card onto a different day.
Expected:
- Toast appears: "Added to day"
- The second day's timeline shows the same place as a new assignment
- No duplicate place row was created (verify by counting place rows in admin or db inspector)

- [ ] **Step 6: Stop stack**

Run: `docker-compose down`

- [ ] **Step 7: Final commit (no-op if nothing pending)**

~~~bash
git status
~~~

Expected: working tree clean. The slice is complete after E2E confirms the drag-promote-assign chain works.

---

## Slice 2 done

After Task 8, slice 2 is shippable as `3.1.0-beta.2`. PR `local/3.1.0` (or a `feat/3.1-slice-2` cut from it) into `prod` once it lands. The next slice in the 3.1.0 spec is **Slice 3 - Chat depth (mentions, typing, pin, search, reply)**; write its plan with the writing-plans skill when ready.
