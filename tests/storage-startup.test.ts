import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { storageStartup } from '../apps/bot/src/storage-startup.js';
import { PocketBaseAdapter } from '../packages/db/src/pocketbase.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const fixture = () => new PocketBaseAdapter('https://fixture.pockethost.io', 'a'.repeat(64));

it('waits through a long staff storage outage, then requires a fresh lease', async () => {
  const db = fixture(), lost = vi.fn();
  const fetch = vi.fn().mockRejectedValueOnce(new Error('private error'))
    .mockResolvedValueOnce(new Response('busy', { status: 503 }))
    .mockResolvedValueOnce(Response.json({ data: true }))
    .mockResolvedValueOnce(Response.json({ data: null }));
  vi.stubGlobal('fetch', fetch);
  const acquire = storageStartup(5000, true)('Lease', () => db.singleton('guild', lost));
  await vi.advanceTimersByTimeAsync(304999);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(lost).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  const release = await acquire;
  expect(fetch).toHaveBeenCalledTimes(3);
  await release();
  expect(vi.getTimerCount()).toBe(0);
  expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain('private');
});

it('preserves the ordinary startup limit outside staff', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  const db = fixture();
  const result = expect(storageStartup(5000, false)('Storage', () => db.scope('guild').ready())).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
  await vi.advanceTimersByTimeAsync(5000);
  await result;
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([400, 401, 403, 404, 409])('does not retry a storage rejection (%i)', async status => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: { code: 'INVALID_INPUT' } }, { status })));
  await expect(storageStartup(900000, true)('Storage', () => fixture().scope('guild').ready())).rejects.toMatchObject({ failure: { httpStatus: status } });
  expect(vi.getTimerCount()).toBe(0);
});

it('does not extend the wait for another owner', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ data: false })));
  await expect(storageStartup(0, true)('Lease', () => fixture().singleton('guild', vi.fn()))).rejects.toThrow('already holds');
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds slow probes and honors a host cooldown across attempts', async () => {
  const db = fixture();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 429, headers: { 'Retry-After': '3600' } })));
  const result = expect(storageStartup(0, true)('Storage', () => db.scope('guild').ready())).rejects.toMatchObject({ code: 'STORAGE_RATE_LIMIT' });
  await vi.advanceTimersByTimeAsync(86400000);
  await result;
  expect(fetch).toHaveBeenCalledTimes(25);
  expect(vi.getTimerCount()).toBe(0);
});

it('does not extend the outage window for an HTML access denial', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Denied</html>', { status: 403 })));
  await expect(storageStartup(0, true)('Storage', () => fixture().scope('guild').ready())).rejects.toMatchObject({ failure: { httpStatus: 403 } });
  expect(vi.getTimerCount()).toBe(0);
});

const hookFailure = () => Response.json({ data: {}, message: 'Something went wrong while processing your request.', status: 400 }, { status: 400 });

it('survives the staff incident sequence and verifies protocols before proceeding', async () => {
  const db = fixture();
  const request = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(hookFailure()).mockResolvedValueOnce(hookFailure())
    .mockResolvedValueOnce(Response.json({ data: { protocol: 1, trafficProtocol: 1, secretsProtocol: 1, messageCacheProtocol: 1 } }));
  vi.stubGlobal('fetch', request);
  const ready = storageStartup(15000, true)('Storage', () => db.scope('guild').ready());
  await vi.advanceTimersByTimeAsync(314999);
  expect(request).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1);
  await ready;
  expect(console.error).toHaveBeenCalledOnce();
  expect(request.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(Array(4).fill('/api/omo/v1/ready'));
});

it('never retries a generic 400 on lease acquisition or on non-staff readiness', async () => {
  const db = fixture();
  vi.stubGlobal('fetch', vi.fn(async () => hookFailure()));
  await expect(storageStartup(900000, true)('Lease', () => db.singleton('guild', vi.fn()))).rejects.toMatchObject({ statusCode: 400 });
  await expect(storageStartup(900000, false)('Storage', () => db.scope('guild').ready())).rejects.toMatchObject({ statusCode: 400 });
  expect(vi.getTimerCount()).toBe(0);
});
