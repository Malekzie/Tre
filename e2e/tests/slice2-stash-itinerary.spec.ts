/**
 * E2E coverage for slice 2: drag a stash card onto a day, watch it
 * become a place + an assignment in one motion. Re-drag the same
 * (now-promoted) card onto a different day and confirm the place is
 * reused rather than re-created.
 *
 * Auth: by default uses E2E_EMAIL + E2E_PASSWORD against /api/auth/login.
 * Set those to credentials of an existing Trek user. Falls back to
 * /api/auth/demo-login (requires DEMO_MODE=true on the server) if no
 * credentials are provided. Set E2E_BASE_URL if the app is not at
 * http://localhost:3000.
 */
import { test, expect, type APIRequestContext, type Page, type Locator } from '@playwright/test';

interface TripFixture {
  tripId: number;
  dayIds: number[];
  stashId: number;
  placeCount: number;
}

async function login(api: APIRequestContext) {
  const email = process.env.E2E_EMAIL;
  const password = process.env.E2E_PASSWORD;
  if (email && password) {
    const res = await api.post('/api/auth/login', { data: { email, password } });
    if (!res.ok()) {
      throw new Error(`login failed (${res.status()}) for ${email}. Check E2E_EMAIL / E2E_PASSWORD.`);
    }
    return;
  }
  const res = await api.post('/api/auth/demo-login');
  if (!res.ok()) {
    throw new Error(
      `No E2E_EMAIL/E2E_PASSWORD set and demo-login failed (${res.status()}). ` +
      `Either export E2E_EMAIL=<user> E2E_PASSWORD=<pw> for an existing account, ` +
      `or restart the server with DEMO_MODE=true.`,
    );
  }
}

async function createTrip(api: APIRequestContext, title: string) {
  const today = new Date();
  const start = today.toISOString().slice(0, 10);
  const end = new Date(today.getTime() + 2 * 86400_000).toISOString().slice(0, 10);
  const res = await api.post('/api/trips', { data: { title, start_date: start, end_date: end, currency: 'USD' } });
  expect(res.ok(), `POST /api/trips → ${res.status()}`).toBeTruthy();
  const body = await res.json();
  return body.trip as { id: number };
}

async function listDays(api: APIRequestContext, tripId: number) {
  const res = await api.get(`/api/trips/${tripId}/days`);
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  return (body.days as { id: number }[]).map(d => d.id);
}

async function createStashItem(api: APIRequestContext, tripId: number, url: string) {
  const res = await api.post(`/api/trips/${tripId}/collab/stash`, { data: { url } });
  expect(res.ok(), `POST /collab/stash → ${res.status()}`).toBeTruthy();
  const body = await res.json();
  return body.item.id as number;
}

async function placesCount(api: APIRequestContext, tripId: number) {
  const res = await api.get(`/api/trips/${tripId}/places`);
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  return (body.places as unknown[]).length;
}

async function dayAssignments(api: APIRequestContext, tripId: number, dayId: number) {
  const res = await api.get(`/api/trips/${tripId}/days`);
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  const day = (body.days as { id: number; assignments?: { place_id: number }[] }[]).find(d => d.id === dayId);
  return day?.assignments ?? [];
}

async function setupTrip(api: APIRequestContext, label: string): Promise<TripFixture> {
  const trip = await createTrip(api, `E2E Slice2 ${label} ${Date.now()}`);
  const dayIds = await listDays(api, trip.id);
  expect(dayIds.length, 'trip should have generated days').toBeGreaterThanOrEqual(2);
  const stashId = await createStashItem(api, trip.id, 'https://maps.google.com/?q=Eiffel+Tower');
  const placeCount = await placesCount(api, trip.id);
  return { tripId: trip.id, dayIds, stashId, placeCount };
}

/**
 * The app reads window.__dragData on drop, so simulate the React DnD
 * lifecycle by dispatching dragstart on the card (which sets the
 * payload via the StashCard onDragStart handler) and drop on the day
 * header. fireEvent-style dispatch is more reliable than Playwright's
 * dragTo when the app uses HTML5 DnD with a global payload.
 */
async function dragStashOntoDay(page: Page, source: Locator, target: Locator) {
  await source.dispatchEvent('dragstart');
  await target.dispatchEvent('dragenter');
  await target.dispatchEvent('dragover');
  await target.dispatchEvent('drop');
  await source.dispatchEvent('dragend');
}

test.describe('slice 2: stash → itinerary drag-drop', () => {
  test.beforeEach(async ({ page }) => {
    await login(page.request);
  });

  test('dragging an open stash card onto a day creates a place and assigns it', async ({ page }) => {
    const fx = await setupTrip(page.request, 'fresh');

    await page.goto(`/trips/${fx.tripId}`);
    await page.getByRole('button', { name: /^stash$/i }).first().click();

    const card = page.getByTestId(`stash-card-${fx.stashId}`);
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('draggable', 'true');

    const dayHeader = page.locator(`[data-day-id="${fx.dayIds[0]}"]`).first();
    await expect(dayHeader).toBeVisible();

    await dragStashOntoDay(page, card, dayHeader);

    await expect(page.getByText(/place created and added to day/i)).toBeVisible({ timeout: 8_000 });

    const assignments = await dayAssignments(page.request, fx.tripId, fx.dayIds[0]);
    expect(assignments).toHaveLength(1);

    const places = await placesCount(page.request, fx.tripId);
    expect(places).toBe(fx.placeCount + 1);

    // Promoted cards leave the default "open" filter — switch to "all" before
    // looking for the indicator pill.
    await page.getByRole('button', { name: /^all$/i }).first().click();
    await expect(page.getByTestId(`stash-card-${fx.stashId}`).getByText(/added to itinerary/i))
      .toBeVisible();
  });

  test('re-dragging an already-promoted card onto a second day reuses the place', async ({ page }) => {
    const fx = await setupTrip(page.request, 'reuse');

    await page.goto(`/trips/${fx.tripId}`);
    await page.getByRole('button', { name: /^stash$/i }).first().click();

    const card = page.getByTestId(`stash-card-${fx.stashId}`);
    const day1 = page.locator(`[data-day-id="${fx.dayIds[0]}"]`).first();
    const day2 = page.locator(`[data-day-id="${fx.dayIds[1]}"]`).first();

    await dragStashOntoDay(page, card, day1);
    await expect(page.getByText(/place created and added to day/i)).toBeVisible({ timeout: 8_000 });

    const placesAfterFirst = await placesCount(page.request, fx.tripId);
    expect(placesAfterFirst).toBe(fx.placeCount + 1);

    // Card is now promoted — flip to "all" filter so we can drag it again.
    await page.getByRole('button', { name: /^all$/i }).first().click();
    const promotedCard = page.getByTestId(`stash-card-${fx.stashId}`);
    await expect(promotedCard).toBeVisible();

    await dragStashOntoDay(page, promotedCard, day2);
    await expect(page.getByText(/^added to day$/i).first()).toBeVisible({ timeout: 8_000 });

    const placesAfterSecond = await placesCount(page.request, fx.tripId);
    expect(placesAfterSecond, 'reuse path should NOT create a second place').toBe(placesAfterFirst);

    const day1Assignments = await dayAssignments(page.request, fx.tripId, fx.dayIds[0]);
    const day2Assignments = await dayAssignments(page.request, fx.tripId, fx.dayIds[1]);
    expect(day1Assignments).toHaveLength(1);
    expect(day2Assignments).toHaveLength(1);
    expect(day1Assignments[0].place_id).toBe(day2Assignments[0].place_id);
  });

  test('dropping with no day header in the page is a no-op (negative)', async ({ page }) => {
    const fx = await setupTrip(page.request, 'noop');

    await page.goto(`/trips/${fx.tripId}`);
    await page.getByRole('button', { name: /stash/i }).first().click();

    const card = page.getByTestId(`stash-card-${fx.stashId}`);
    await card.dispatchEvent('dragstart');
    await card.dispatchEvent('dragend');

    const places = await placesCount(page.request, fx.tripId);
    expect(places).toBe(fx.placeCount);
  });
});
