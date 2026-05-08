// FE-COMP-STASH-001 to FE-COMP-STASH-004
vi.mock('../../api/websocket', () => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  getSocketId: vi.fn(() => null),
  setRefetchCallback: vi.fn(),
  setPreReconnectHook: vi.fn(),
  addListener: vi.fn(),
  removeListener: vi.fn(),
}));

import { render, screen, waitFor, fireEvent } from '../../../tests/helpers/render';
import { http, HttpResponse } from 'msw';
import { server } from '../../../tests/helpers/msw/server';
import { useAuthStore } from '../../store/authStore';
import { useTripStore } from '../../store/tripStore';
import { resetAllStores, seedStore } from '../../../tests/helpers/store';
import { buildUser, buildTrip, buildPlace, buildAssignment } from '../../../tests/helpers/factories';
import CollabStash from './CollabStash';

const currentUser = buildUser({ id: 1, username: 'testuser' });
const defaultProps = { tripId: 1, currentUser };

const openItem = {
  id: 11,
  trip_id: 1,
  user_id: 1,
  url: 'https://maps.google.com/maps?q=Eiffel',
  title: 'Eiffel Tower',
  description: null,
  image_url: null,
  site_name: null,
  domain: 'maps.google.com',
  kind: 'place',
  status: 'open',
  promoted_to: null,
  promoted_id: null,
  created_at: '2026-05-01T00:00:00Z',
  author: { id: 1, username: 'testuser', avatar: null, avatar_url: null },
  reactions: [],
};

const promotedItem = (promotedPlaceId: number) => ({
  ...openItem,
  id: 22,
  status: 'promoted',
  promoted_to: 'place',
  promoted_id: promotedPlaceId,
});

beforeEach(() => {
  resetAllStores();
  (window as any).__dragData = null;
  seedStore(useAuthStore, { user: currentUser, isAuthenticated: true });
  seedStore(useTripStore, { trip: buildTrip({ id: 1 }) });
});

afterEach(() => {
  (window as any).__dragData = null;
});

describe('CollabStash drag + indicator', () => {
  it('FE-COMP-STASH-001: open item card is draggable', async () => {
    server.use(http.get('/api/trips/1/collab/stash', () => HttpResponse.json({ items: [openItem] })));

    render(<CollabStash {...defaultProps} />);
    const card = await screen.findByTestId(`stash-card-${openItem.id}`);
    expect(card.getAttribute('draggable')).toBe('true');
  });

  it('FE-COMP-STASH-002: dragstart on open card sets window.__dragData with kind="stash"', async () => {
    server.use(http.get('/api/trips/1/collab/stash', () => HttpResponse.json({ items: [openItem] })));

    render(<CollabStash {...defaultProps} />);
    const card = await screen.findByTestId(`stash-card-${openItem.id}`);
    fireEvent.dragStart(card);
    expect((window as any).__dragData).toMatchObject({
      kind: 'stash',
      stashId: openItem.id,
    });
  });

  it('FE-COMP-STASH-003: promoted item with an assignment shows "Added to itinerary"', async () => {
    const place = buildPlace({ id: 99, name: 'Eiffel Tower' });
    seedStore(useTripStore, {
      trip: buildTrip({ id: 1 }),
      places: [place],
      assignments: { '1': [buildAssignment({ id: 7, day_id: 1, place_id: 99, place })] },
    });
    server.use(http.get('/api/trips/1/collab/stash', () => HttpResponse.json({ items: [promotedItem(99)] })));

    render(<CollabStash {...defaultProps} />);
    fireEvent.click(await screen.findByText(/^all$/i));
    await waitFor(() => expect(screen.getByText(/added to itinerary/i)).toBeInTheDocument());
  });

  it('FE-COMP-STASH-004: promoted item without any assignment shows "In places" hint', async () => {
    const place = buildPlace({ id: 99, name: 'Eiffel Tower' });
    seedStore(useTripStore, {
      trip: buildTrip({ id: 1 }),
      places: [place],
      assignments: {},
    });
    server.use(http.get('/api/trips/1/collab/stash', () => HttpResponse.json({ items: [promotedItem(99)] })));

    render(<CollabStash {...defaultProps} />);
    fireEvent.click(await screen.findByText(/^all$/i));
    await waitFor(() => expect(screen.getByText(/in places/i)).toBeInTheDocument());
  });
});
