# Trek 3.1.0 — Customizable Trip Dashboard (Slices 6 & 7)

**Date:** 2026-05-05
**Fork:** malekzie/trek (this repo, prod branch)
**Baseline:** 3.0.16
**Target:** 3.1.0 (folds in alongside the existing 5 collab slices)

> **Note:** This spec extends `2026-05-04-trek-3-1-0-design.md`. That spec defines collab suite slices 1-5. This spec adds slices 6 and 7 — the customizable trip dashboard. Slices 6 and 7 ship after slices 1-5 so dashboard tiles wrap the upgraded collab components.

## Theme

Add a per-trip Dashboard surface — admin-installable addon (like Vacay / Atlas / Journey) that gives each user a customizable layout of tiles. Chat lives as an optional fixed sidebar; the rest of the screen is a column-snap grid that the user arranges with drag, resize (4 preset sizes), and a tile catalog.

## Scope

In:
- New `dashboard` addon (`type='trip'`, default disabled)
- Per-(user, trip) layout storage with global default + reset
- Chat sidebar with left/right/hidden user pick
- Column-snap grid via `react-grid-layout` (4 cols when chat hidden, 3 cols when chat shown)
- 4 preset tile sizes: 1×1, 2×1, 1×2, 2×2 (via tile menu, no drag-resize handles)
- Edit-mode toggle: empty cells light up with "+", tiles get drag handles + size picker + remove
- Lean default layout (Slice 6): chat sidebar left + Notes 2×1 + Polls 1×1 + Stash 1×1
- Lean default layout (Slice 7 onward): inserts Day Summary 2×1 below the existing default tiles
- Mobile: vertical stack ordered by (y, x), no customization
- 11 tile types in catalog: notes, polls, stash, whatsnext, weather, daySummary, todos, budgetGlance, cover, presence, journeyEntries
  (chat is sidebar, not a catalog tile)

Out (deferred to 3.2.0+):
- Global cross-trip dashboard (3.2.0 candidate)
- Drag-resize free dimensions
- Mobile-specific layouts
- Layout sharing between users
- Tile-level permissions
- Custom tile authoring

---

## Architecture

### Addon registration

New row in the existing `addons` table, seeded by migration:

```sql
INSERT OR IGNORE INTO addons (id, name, description, type, icon, enabled, sort_order)
VALUES ('dashboard', 'Dashboard',
        'Customizable trip homepage with chat sidebar + draggable tiles',
        'trip', 'LayoutGrid', 0, 1);
```

`type='trip'` means it appears in the trip-internal nav (alongside Itinerary / Map / Collab / Memories). `enabled=0` = admins opt in per install. `sort_order=1` = if enabled, becomes the trip's first tab (the new "homepage").

### Where it sits

Route: `/trips/:id/dashboard`. Component: `client/src/components/Dashboard/DashboardPanel.tsx`. Trip nav (existing pattern in CollabPanel and similar) adds a Dashboard entry conditional on `isAddonEnabled('dashboard')`.

Coexistence: dashboard does NOT replace or disable the Collab tab. Both can be enabled simultaneously. 3.2.0 will revisit deprecating the standalone Collab tab once dashboard adoption is proven.

### Tile catalog

Central registry at `client/src/components/Dashboard/tiles/catalog.ts`:

```ts
export type TileKind =
  | 'notes' | 'polls' | 'stash' | 'whatsnext'
  | 'weather' | 'daySummary' | 'todos' | 'budgetGlance'
  | 'cover' | 'presence' | 'journeyEntries'

export interface TileSize { w: 1 | 2; h: 1 | 2 }

export interface TileSpec {
  id: TileKind
  label: string
  icon: LucideIcon
  defaultSize: TileSize
  allowedSizes: TileSize[]
  Component: React.ComponentType<TileProps>
  isAvailable?: (ctx: TileContext) => boolean
}

export interface TileContext {
  tripId: number
  addonsEnabled: Record<string, boolean>
  tripHasDestination: boolean
  tripHasJourneyLink: boolean
}
```

Each tile is its own file in `tiles/`. Unknown tile id in a saved layout is silently skipped (forward-compat for future tile additions).

### Library

`react-grid-layout ^1.4.x` (~30 KB gz, MIT). One new top-level dep. No new transitive concerns. Used with `<WidthProvider>` for breakpoint handling.

### Chat sidebar

Rendered as a flex sibling of the grid — NOT inside the grid. Width fixed at 340px when visible. When `chatSide === 'hidden'`, the grid expands to full width. Chat is NOT in `tiles/catalog.ts`.

---

## Storage + API

### Schema (1 migration appended to `server/src/db/migrations.ts`)

```sql
CREATE TABLE user_dashboard_layouts (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trip_id   INTEGER REFERENCES trips(id) ON DELETE CASCADE,
  layout    TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, trip_id)
);
CREATE INDEX idx_user_dashboard_user
  ON user_dashboard_layouts(user_id);
CREATE UNIQUE INDEX idx_user_dashboard_global
  ON user_dashboard_layouts(user_id) WHERE trip_id IS NULL;
```

`trip_id IS NULL` row = the user's global default. SQLite treats NULLs as distinct in PRIMARY KEY, so the partial unique index enforces "exactly one global default per user."

Same migration also seeds the `dashboard` addon row.

### Layout JSON shape

```ts
interface DashboardLayout {
  chatSide: 'left' | 'right' | 'hidden'
  tiles: Array<{
    id: TileKind
    x: number  // grid column index, 0..maxCols-1 (clipped on render)
    y: number  // grid row, 0..N
    w: 1 | 2
    h: 1 | 2
  }>
}
```

`maxCols` is 4 when `chatSide === 'hidden'`, 3 otherwise. Stored x values larger than `maxCols-1` are clipped to fit on render (no separate stored shape).

### Default (shipped in Slice 6 — uses only Slice-6 tiles)

```json
{
  "chatSide": "left",
  "tiles": [
    { "id": "notes", "x": 0, "y": 0, "w": 2, "h": 1 },
    { "id": "polls", "x": 2, "y": 0, "w": 1, "h": 1 },
    { "id": "stash", "x": 0, "y": 1, "w": 1, "h": 1 }
  ]
}
```

Slice 7 updates `DEFAULT_LAYOUT` to insert `daySummary` (2×1 at y=1) — new users post-Slice-7 see it; existing users with saved layouts keep theirs.

### Validation

Shared zod module `server/src/lib/dashboardLayoutSchema.ts`:

```ts
import { z } from 'zod';

export const TILE_KINDS = [
  'notes', 'polls', 'stash', 'whatsnext',
  'weather', 'daySummary', 'todos', 'budgetGlance',
  'cover', 'presence', 'journeyEntries',
] as const;
export type TileKind = typeof TILE_KINDS[number];

export const tileSizeSchema = z.object({
  w: z.union([z.literal(1), z.literal(2)]),
  h: z.union([z.literal(1), z.literal(2)]),
});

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

export type DashboardLayout = z.infer<typeof dashboardLayoutSchema>;

// Slice 6 ships this default. Slice 7 adds the daySummary entry.
export const DEFAULT_LAYOUT: DashboardLayout = {
  chatSide: 'left',
  tiles: [
    { id: 'notes', x: 0, y: 0, w: 2, h: 1 },
    { id: 'polls', x: 2, y: 0, w: 1, h: 1 },
    { id: 'stash', x: 0, y: 1, w: 1, h: 1 },
  ],
};
```

Client mirrors at `client/src/types/dashboardLayout.ts` (kept in sync manually, matches the proven Trek pattern).

### API (3 endpoints)

New sub-router `server/src/routes/dashboardLayout.ts` mounted at `/api/users/me`:

- `GET /dashboard-layout?tripId=N` → returns the *effective* layout. Resolution order: trip override → global default → DEFAULT_LAYOUT.
- `GET /dashboard-layout` (no tripId) → returns the user's global default (or DEFAULT_LAYOUT if none saved).
- `PUT /dashboard-layout` body `{ layout, tripId? }` → upserts. `tripId` omitted = global default; provided = trip override. Validated by zod, 400 on invalid.
- `DELETE /dashboard-layout?tripId=N` → resets the trip override (deletes the row). `tripId` required.

All endpoints behind `authenticate`. User identity from `authReq.user.id` only.

No WebSocket broadcast — layout is per-user, not collaborative.

### Tests

- Migration: table + both indexes exist.
- Service: get-effective resolution order; upsert global vs trip; delete override leaves global untouched.
- Routes: GET with/without tripId, PUT global vs trip, DELETE, 400 invalid, 401 no auth, 401 cross-user write attempt rejected.

---

## Slice 6 — Dashboard foundation (4-5 weeks)

### What ships
- New `dashboard` addon (admin-toggled per install).
- `/trips/:id/dashboard` route + `DashboardPanel` mounted by trip nav.
- Chat sidebar (left/right/hidden user pick).
- `react-grid-layout` integration with column-snap, 4 sizes (1×1 / 2×1 / 1×2 / 2×2).
- Edit mode toggle: empty cells become "+" placeholders, tiles get drag handles + size picker + remove.
- 4 tiles in catalog: Notes, Polls, Stash, What's Next (each wraps the upgraded component from slices 1-5).
- Reset to global default + Save current as default.
- Mobile vertical stack (no customization).

### File structure

**Server:**
- `server/src/lib/dashboardLayoutSchema.ts`
- `server/src/services/dashboardLayoutService.ts`
- `server/src/routes/dashboardLayout.ts`
- `server/src/db/migrations.ts` (append migration: table + indexes + addon seed)
- `server/src/app.ts` (mount route)

**Client:**
- `client/src/types/dashboardLayout.ts`
- `client/src/api/client.ts` (extend `userApi`)
- `client/src/hooks/useDashboardLayout.ts`
- `client/src/components/Dashboard/DashboardPanel.tsx`
- `client/src/components/Dashboard/DashboardGrid.tsx`
- `client/src/components/Dashboard/DashboardChatSidebar.tsx`
- `client/src/components/Dashboard/DashboardEditToolbar.tsx`
- `client/src/components/Dashboard/tiles/catalog.ts`
- `client/src/components/Dashboard/tiles/TileBase.tsx`
- `client/src/components/Dashboard/tiles/TileNotes.tsx`
- `client/src/components/Dashboard/tiles/TilePolls.tsx`
- `client/src/components/Dashboard/tiles/TileStash.tsx`
- `client/src/components/Dashboard/tiles/TileWhatsNext.tsx`

**Trip nav integration:**
- The trip layout (existing pattern in CollabPanel) gets a Dashboard entry conditional on `isAddonEnabled('dashboard')`. `sort_order=1` puts it first when enabled.

### Edit mode mechanics

- `DashboardPanel` holds `isEditing: boolean` state.
- When `isEditing`: RGL gets `isDraggable={true}`, `isResizable={false}` (we expose size via the menu, not handles); empty cells are rendered as "+" buttons that open the catalog modal; each `TileBase` shows a kebab menu (resize + remove) with a faint dashed border.
- "Done" button in toolbar exits edit mode and saves via `setLayout(next, tripId)`.
- Optimistic update + rollback on PUT failure (proven pattern from 3.0.16).

### Reset UX

- Toolbar button "Reset to my default" appears only when the current view IS a trip override (i.e. trip has a row in `user_dashboard_layouts`). Click → confirm modal → DELETE → next mount fetches the global default.
- Toolbar button "Save current as my default" — saves the current layout as the user's global default (PUT without tripId).

### Mobile

- Breakpoint at 1024px (matches existing `useIsDesktop` pattern in CollabPanel).
- Mobile renders the chat sidebar as a collapsible header pinned to the top of the scroll (tap to expand a chat sheet over the tiles). When `chatSide === 'hidden'`, the chat header is hidden too. Tiles render below the chat header in a single column ordered by saved `(y, x)` ascending, ignoring `w`/`h`. No drag, no edit on mobile.

### Tests

- Schema: round-trips, rejects bad shape, required-fields validation.
- Service: get-effective resolution order; upsert; delete.
- Routes: GET effective with/without tripId, PUT global vs trip, DELETE, 400 invalid, 401 no auth.
- Hook: fetch on mount, optimistic update, rollback, reset.
- DashboardGrid: renders tiles at correct positions; edit mode shows "+" cells; size picker updates layout.
- TileBase: kebab menu options, remove fires layout update, size picker constrains to allowed sizes per tile.
- Mobile: vertical stack respects (y, x) order, no drag handles.

---

## Slice 7 — Widget expansion (1.5-2 weeks)

7 new tile components, each one file in `client/src/components/Dashboard/tiles/`. No schema changes. No new endpoints — every tile reuses an existing API client method.

| Tile | File | Wraps / data source | Default size | Allowed sizes | Catalog gate |
|---|---|---|---|---|---|
| Weather | `TileWeather.tsx` | `weatherApi.getDetailedWeather(tripId)` | 2×1 | 2×1, 2×2 | trip has destination |
| Day Summary | `TileDaySummary.tsx` | `tripsApi.getTripSummary(tripId)` — today's day or first upcoming | 2×1 | 2×1, 2×2 | always |
| Todos | `TileTodos.tsx` | `todoApi.list(tripId)` filtered to `done=false`, top 5 | 1×2 | 1×1, 1×2, 2×2 | `todo` addon enabled |
| Budget Glance | `TileBudgetGlance.tsx` | `budgetApi.list(tripId)` aggregated to total spent / budgeted + top 3 categories | 1×1 | 1×1, 2×1 | `budget` addon enabled |
| Cover | `TileCover.tsx` | trip cover image + name + days-until-departure countdown | 2×1 | 1×1, 2×1 | always |
| Presence | `TilePresence.tsx` | `useCollabPresence(tripId)` from slice 1 + trip members | 1×1 | 1×1, 2×1 | `collab` addon enabled |
| Journey Entries | `TileJourneyEntries.tsx` | `journeyApi.listEntries({ tripId })` recent 5 | 1×2 | 1×1, 1×2, 2×2 | `journey` addon enabled, trip has journey link |

### Catalog gating

`TileSpec.isAvailable(ctx)` callback receives `{ tripId, addonsEnabled, tripHasDestination, tripHasJourneyLink }`. Returns false → tile hidden from catalog AND existing instances render a small "Tile unavailable on this trip — remove or change" message inside `TileBase`. Same fallback pattern proven in 3.0.16.

### Per-tile tests

- Renders with mocked data.
- Renders loading skeleton during fetch.
- Renders friendly empty state.
- Renders error state silently (logs but neutral UI).
- Catalog `isAvailable` returns false → tile not in picker.

### No drag/resize logic in tile files

All drag and size logic lives in `DashboardGrid` + `TileBase` from Slice 6. New tiles are pure content components.

---

## Release engineering

### Slice ordering

| Beta | Slice | Notes |
|------|-------|-------|
| beta.1 | Presence + unread (existing 3.1.0 spec) | foundational — `useCollabPresence` used by dashboard presence tile |
| beta.2 | Stash → itinerary | independent |
| beta.3 | Chat depth | mentions, pin, search, reply |
| beta.4 | Polls Light | deadline, auto-close, decision pin |
| beta.5 | Notes (history + attach) | revisions + day/place attach |
| beta.6 | Dashboard foundation (this spec) | grid + chat sidebar + edit mode + 4 collab tiles wrapping upgraded components |
| beta.7 | Dashboard widgets (this spec) | 7 trip-data tiles |
| 3.1.0 | (no code change — drop suffix, tag) | |

### Branch model

Each slice on its own short-lived `feat/3.1-<slice>` branch off `prod`, merged back per slice. Dashboard slices: `feat/3.1-dashboard-foundation` and `feat/3.1-dashboard-widgets`.

### Migration safety

Slice 6 ships 1 migration (`user_dashboard_layouts` table + `dashboard` addon row). Dashboard addon ships `enabled=0` so admins explicitly opt in — zero impact on existing installs that don't enable it.

Slice 7 ships zero migrations.

### Feature flag

None. The `dashboard` addon's `enabled` flag IS the gate. Admins disable it instantly to roll back.

### Risks specific to dashboard

- **`react-grid-layout` SSR/hydration quirks** — lib uses CSS measurements. Trek client-renders entirely (no SSR), so no SSR risk; verify on first foundation PR.
- **Mobile vertical-stack ordering surprises** — users may not realize tile (y, x) order also drives mobile order. Mitigation: edit-mode toolbar shows a small "↕ This is also your mobile order" hint near the grid.
- **Tile component breakage when collab slices 1-5 evolve** — slice 6 wrappers (TileNotes, TilePolls, etc.) take the same props the standalone components take. Existing CollabPanel keeps working unchanged (mounted under `/trips/:id/collab` even with dashboard enabled, so users have both surfaces).

### Coexistence with Collab tab

Enabling the `dashboard` addon does NOT disable the `collab` addon. Both can be enabled simultaneously — admins choose. Most likely rollout path: enable both during 3.1.0, deprecate the standalone Collab tab in 3.2.0 once dashboard adoption is proven.

## Out of scope (deferred)

- Global cross-trip dashboard (3.2.0 candidate)
- Drag-resize free dimensions
- Mobile-specific layouts
- Layout sharing between users
- Tile-level permissions
- Custom tile authoring
