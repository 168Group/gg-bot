import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { postCommand, type Command } from '../assistant/transport.js';

// Offline website v1 handoff fixture. No live credentials or network.
const bytes = '{"op":"message","guildId":"111111111111111111","channelId":"222222222222222222","actorId":"333333333333333333","requestId":"444444444444444444","text":"Create a public Smash night every other Friday from March 5 through May 28 2027, 6 to 9 pm, tabletop."}';
const message = JSON.parse(bytes) as Extract<Command, { op: 'message' }>;
const actionId = 'bd3492de-bca1-4b67-8925-4ac29dd2454b';
const preview = { kind: 'preview', text: 'Sample ✨', canConfirm: true, actionId, expiresAt: '2027-01-15T08:10:00.000Z' };
const signing = 'test-only-signing-key-32-characters', key = 'gg_test_' + 'f'.repeat(64);
const values: Record<string, string> = { GG_ASSISTANT_ORIGIN: 'https://fixture.invalid', GG_ASSISTANT_API_KEY: key, GG_EVENTS_SIGNING_SECRET: signing };
const secrets = { get: async (name: string) => values[name]! };
const ok = () => Response.json(preview);

describe('signed staff transport fixtures', () => {
  it('matches the exact published v1 bytes and signature without accessing the community key', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1800000000000);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ok());
    const get = vi.fn(secrets.get);
    expect(await postCommand({ get }, message, { fetcher })).toEqual(preview);
    expect(get.mock.calls.flat()).toEqual(Object.keys(values));
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://fixture.invalid/api/v1/discord/events');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, 'X-GG-Timestamp': '1800000000',
        'X-GG-Signature': 'c76bef092d284a11d5cdced1ba1df0c19cdfb748e7bf7a56bcc55c931f672538' } });
    expect(Buffer.isBuffer(init!.body)).toBe(true);
    expect(String(init!.body)).toBe(bytes);
    clock.mockRestore();
  });
  it.each(['http://fixture.invalid', 'https://fixture.invalid/path', 'https://other@fixture.invalid', 'https://fixture.invalid?q=1', 'invalid'])('refuses unsafe origins %s', async origin => {
    const fetcher = vi.fn();
    await expect(postCommand({ get: async name => name === 'GG_ASSISTANT_ORIGIN' ? origin : secrets.get(name) }, message, { fetcher })).rejects.toMatchObject({ kind: 'unavailable' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('fails closed on missing, weak or overlapping credentials, extra fields and invalid source IDs', async () => {
    const fetcher = vi.fn();
    for (const value of [key, 'weak', '']) {
      await expect(postCommand({ get: async name => name === 'GG_EVENTS_SIGNING_SECRET' ? value : secrets.get(name) }, message, { fetcher })).rejects.toMatchObject({ kind: 'unavailable' });
    }
    await expect(postCommand({ get: async () => { throw new Error(signing); } }, message, { fetcher })).rejects.toThrow('Event assistant request failed.');
    for (const data of [{ roles: ['admin'] }, { guildId: '123' }, { requestId: '0'.repeat(18) }, { text: 'x'.repeat(2001) },
      { text: '   ' }, { op: 'confirm', actionId }, { actionId: 'bad' }]) {
      await expect(postCommand(secrets, { ...message, ...data } as Command, { fetcher })).rejects.toMatchObject({ kind: 'invalid' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([[307, 'unavailable'], [401, 'denied'], [403, 'denied'], [404, 'stale'], [409, 'stale'], [410, 'stale'], [429, 'limited']] as const)('does not follow redirects or leak HTTP %s errors', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(signing, { status, headers: { Location: 'https://elsewhere.invalid', 'Retry-After': '30' } }));
    const before = Date.now();
    const error = await postCommand(secrets, message, { fetcher }).catch(e => e);
    expect(error.kind).toBe(kind); expect(JSON.stringify(error)).not.toContain(signing);
    if (status === 429) expect(error.retryAt).toBeGreaterThanOrEqual(before + 30_000);
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('passes only validated 400 feedback to Discord', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 'invalid_date', message: 'Check the date.' } }, { status: 400 }));
    await expect(postCommand(secrets, message, { fetcher })).rejects.toMatchObject({ kind: 'invalid', feedback: 'Check the date.' });
  });
  it.concurrent.each(['network', 'timeout', 'body timeout', '5xx', '429'])('retries %s only with identical bytes and a fresh signature', async failure => {
    const calls: RequestInit[] = [];
    const fetcher: typeof fetch = async (_, init) => {
      calls.push(init!);
      if (calls.length === 2) return ok();
      if (failure === 'network') throw new Error(signing);
      const signal = init!.signal!;
      if (failure === 'timeout') return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      if (failure === 'body timeout') return new Response(new ReadableStream({ start(c) { signal.addEventListener('abort', () => c.error(signal.reason)); } }), { headers: { 'Content-Type': 'application/json' } });
      return new Response(null, { status: failure === '429' ? 429 : 503, headers: { 'Retry-After': '1' } });
    };
    await postCommand(secrets, { ...message, text: 'Create a public café night 🎲' }, { fetcher, timeoutMs: 50 });
    expect(calls).toHaveLength(2);
    const [first, second] = calls.map(init => {
      const headers = new Headers(init!.headers), timestamp = headers.get('X-GG-Timestamp')!;
      expect(headers.get('X-GG-Signature')).toBe(createHmac('sha256', signing).update(`v1.${timestamp}.${init!.body}`).digest('hex'));
      return { timestamp: Number(timestamp), body: init!.body };
    });
    expect(first!.body).toBe(second!.body); expect(second!.timestamp).toBeGreaterThan(first!.timestamp);
  });
  it.concurrent.each([
    { kind: 'schedule', date: '2027-03-05', messages: Array(5).fill('Page') },
    { kind: 'schedule', date: '2027-03-05', messages: ['x'.repeat(1901)] },
    { ...preview, actionId: 'unsafe' }, { ...preview, text: 'x'.repeat(2001) }, { ...preview, kind: 'clarification' }, { kind: 'cancelled', text: 'wrong op' }])('never accepts malformed, oversized or mismatched responses', async data => {
    let count = 0;
    const fetcher = async () => { count++; return Response.json(data); };
    await expect(postCommand(secrets, message, { fetcher })).rejects.toMatchObject({ kind: 'uncertain' });
    expect(count).toBe(2);
  });
});
