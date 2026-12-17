import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ticketSender } from '../tickets/transport.js';

// Offline fixture. Advance the retry clock without contacting Discord or the website.
vi.mock('node:timers/promises', () => ({
  setTimeout: async (ms: number) => { vi.setSystemTime(Date.now() + ms); }
}));
const origin = 'https://www.gottagacha.com', key = 'gg_test_' + 'a'.repeat(64), signing = 'fixture-signing-secret-32-characters';
const values: Record<string, string> = { GG_ASSISTANT_ORIGIN: origin, GG_ASSISTANT_API_KEY: key, GG_EVENTS_SIGNING_SECRET: signing };
const thread = { guildId: '111111111111111111', parentId: '222222222222222222', threadId: '333333333333333333' };
const bytes = '{"op":"ticket_wake","guildId":"111111111111111111","parentId":"222222222222222222","threadId":"333333333333333333"}';
const ok = () => Response.json({ ok: true });
const controller = () => new AbortController();
const get = async (name: string) => values[name]!;
const status = (code: number, retryAfter = '2') => new Response(null, { status: code, headers: {
  'Retry-After': retryAfter, Location: 'https://redirect.invalid'
} });

describe('staff forum signed wake transport', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1800000000000); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('projects the exact four fields and signs identical UTF-8 bytes anew after a busy response', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(status(409)).mockResolvedValueOnce(ok());
    const secrets = { get: vi.fn(get) }, timer = vi.spyOn(AbortSignal, 'timeout');
    const input = { ...thread, actorId: 'private', content: 'sensitive fixture', op: 'confirm' };
    expect(await ticketSender(secrets, fetcher)(input, controller().signal)).toBe(true);
    expect(secrets.get.mock.calls.flat()).toEqual(Object.keys(values));
    expect(timer).toHaveBeenCalledWith(25_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [index, [url, init]] of fetcher.mock.calls.entries()) {
      expect(String(url)).toBe(origin + '/api/v1/discord/event-requests/wake');
      expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal) });
      expect(Buffer.isBuffer(init?.body)).toBe(true);
      expect(String(init?.body)).toBe(bytes);
      const timestamp = String(1800000000 + index);
      expect(init?.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + key,
        'X-GG-Timestamp': timestamp,
        'X-GG-Signature': createHmac('sha256', signing).update('v1.' + timestamp + '.' + bytes).digest('hex') });
    }
  });

  it.each(['2.5', new Date(1800000003000).toUTCString()])('honors Retry-After %s before signing again', async header => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(status(429, header)).mockResolvedValueOnce(ok());
    expect(await ticketSender({ get }, fetcher)(thread, controller().signal)).toBe(true);
    expect(Date.now()).toBe(header === '2.5' ? 1800000002500 : 1800000003000);
  });

  it('respects a long rate limit across threads and leaves recovery to cron', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(status(429, '300')).mockResolvedValueOnce(ok());
    const send = ticketSender({ get }, fetcher);
    expect(await send(thread, controller().signal)).toBe(false);
    expect(await send({ ...thread, threadId: '444444444444444444' }, controller().signal)).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now() + 300_000);
    expect(await send(thread, controller().signal)).toBe(true);
  });

  it('bounds retries for timeouts, server failures and repeated busy responses', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new DOMException('fixture', 'TimeoutError'))
      .mockResolvedValueOnce(status(503)).mockResolvedValueOnce(status(409));
    expect(await ticketSender({ get }, fetcher)(thread, controller().signal)).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls.every(([, init]) => init?.body === fetcher.mock.calls[0]![1]!.body)).toBe(true);
  });

  it('does not retry a stopped worker or disclose an exception', async () => {
    const stop = controller();
    const fetcher = vi.fn<typeof fetch>(async () => { stop.abort(); throw Error(signing); });
    const send = ticketSender({ get }, fetcher);
    expect(await send(thread, stop.signal)).toBe(false);
    expect(await send(thread, stop.signal)).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('rejects redirects, access failures and invalid receipts', async () => {
    for (const response of [status(307), status(401), status(403), status(404), status(408), Response.json({ ok: false }), Response.json({ ok: 'true' })]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response);
      expect(await ticketSender({ get }, fetcher)(thread, controller().signal)).toBe(false);
      expect(fetcher).toHaveBeenCalledOnce();
    }
  });

  it('refuses invalid IDs, wrong origins, overlapping keys and missing credentials before transport', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const overrides of [{ GG_ASSISTANT_ORIGIN: 'https://other.invalid' }, { GG_ASSISTANT_ORIGIN: origin + '/bad' },
      { GG_ASSISTANT_API_KEY: '' }, { GG_EVENTS_SIGNING_SECRET: key }]) {
      const settings: Record<string, string | undefined> = { ...values, ...overrides };
      expect(await ticketSender({ get: async name => settings[name]! }, fetcher)(thread, controller().signal)).toBe(false);
    }
    expect(await ticketSender({ get }, fetcher)({ ...thread, threadId: '' }, controller().signal)).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
