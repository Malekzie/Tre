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
