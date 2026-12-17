import { createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { BotModuleContext } from '../../../packages/module-sdk/src/server.js';
import { API_KEY_PATTERN } from '../client.js';
import { discordId as snowflake } from '../definition.js';

const source = { guildId: snowflake, channelId: snowflake, actorId: snowflake, requestId: snowflake };
const content = z.string().min(1).max(2000).refine(text => text.trim().length > 0);
const commandSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('message'), ...source, text: content, actionId: z.uuid().optional() }),
  z.strictObject({ op: z.enum(['confirm', 'cancel']), ...source, actionId: z.uuid() })
]);
export type Command = z.infer<typeof commandSchema>;
const review = { text: content, actionId: z.uuid(), expiresAt: z.iso.datetime() };
const responseSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('schedule'), date: z.iso.date(), messages: z.array(content.max(1900)).min(1).max(4) }),
  z.strictObject({ kind: z.literal('clarification'), ...review, canConfirm: z.literal(false) }),
  z.strictObject({ kind: z.literal('preview'), ...review, canConfirm: z.boolean() }),
  z.strictObject({ kind: z.literal('confirmed'), text: content, eventId: z.uuid(), url: z.url().nullable() }),
  z.strictObject({ kind: z.literal('cancelled'), text: content })
]);
export type AssistantResponse = z.infer<typeof responseSchema>;
export type Review = Extract<AssistantResponse, { kind: 'preview' | 'clarification' }>;

export class AssistantError extends Error {
  constructor(readonly kind: 'unavailable' | 'invalid' | 'denied' | 'stale' | 'limited' | 'uncertain',
    readonly feedback?: string, readonly retryAt = 0) {
    // Never put response bodies, staff input or network exceptions in the error message.
    super('Event assistant request failed.');
  }
}

const unavailable = () => new AssistantError('unavailable');
const uncertain = () => new AssistantError('uncertain');

export async function assistantCredentials(secrets: BotModuleContext['secrets']) {
  try {
    const [origin, key, signing] = await Promise.all([
      secrets.get('GG_ASSISTANT_ORIGIN'), secrets.get('GG_ASSISTANT_API_KEY'), secrets.get('GG_EVENTS_SIGNING_SECRET')
    ]);
    const url = new URL(origin);
    if (url.protocol !== 'https:' || origin.replace(/\/$/, '') !== url.origin || !API_KEY_PATTERN.test(key)
      || signing.length < 32 || signing === key) throw unavailable();
    return { origin: url.origin, key, signing };
  } catch { throw unavailable(); }
}

export function signedHeaders({ key, signing }: { key: string; signing: string }, body: Buffer) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', signing).update(`v1.${timestamp}.`).update(body).digest('hex');
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`,
    'X-GG-Timestamp': timestamp, 'X-GG-Signature': signature };
}

export async function readJson(response: Response, limit = 128 * 1024): Promise<unknown> {
  if (!response.body || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')
    || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw uncertain();
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) { await reader.cancel(); throw uncertain(); }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { reader.releaseLock(); }
}

async function decode(response: Response, command: Command): Promise<AssistantResponse> {
  if (response.status === 400) {
    const error = z.object({ error: z.object({ code: z.string(), message: content }) })
      .safeParse(await readJson(response).catch(() => null));
    throw new AssistantError('invalid', error.data?.error.message);
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    if ([401, 403].includes(response.status)) throw new AssistantError('denied');
    if ([404, 409, 410].includes(response.status)) throw new AssistantError('stale');
    if (response.status === 429) {
      const header = response.headers.get('retry-after') ?? '';
      const retryAt = /^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header);
      throw new AssistantError('limited', undefined, Number.isFinite(retryAt) ? retryAt : Date.now() + 60_000);
    }
    if (response.status >= 500 || response.status === 408) throw uncertain();
    throw unavailable(); // Includes all redirects. Never send the bearer token to a Location.
  }
  const result = responseSchema.safeParse(await readJson(response));
  if (!result.success) throw uncertain();
  const value = result.data;
  switch (command.op) {
    case 'confirm':
      if (value.kind !== 'confirmed') throw uncertain();
      break;
    case 'cancel':
      if (value.kind !== 'cancelled') throw uncertain();
      break;
    case 'message':
      if (value.kind === 'confirmed' || value.kind === 'cancelled') throw uncertain();
      if (command.actionId && (value.kind === 'schedule' || command.actionId === value.actionId)) throw uncertain();
  }
  return value;
}

type Options = { fetcher?: typeof fetch; signal?: AbortSignal; timeoutMs?: number };

/** Resolve secrets once per operation. Both attempts sign the very same bytes and Discord source ID. */
export async function postCommand(secrets: BotModuleContext['secrets'], input: Command, options: Options = {}): Promise<AssistantResponse> {
  const parsed = commandSchema.safeParse(input);
  if (!parsed.success) throw new AssistantError('invalid');
  const body = Buffer.from(JSON.stringify(parsed.data), 'utf8');
  if (body.length > 16 * 1024) throw new AssistantError('invalid');
  const credentials = await assistantCredentials(secrets);
  const endpoint = new URL('/api/v1/discord/events', credentials.origin);
  const overall = AbortSignal.timeout(65_000);
  const lifetime = options.signal ? AbortSignal.any([overall, options.signal]) : overall;
  let ambiguous = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (lifetime.aborted) throw uncertain();
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(options.timeoutMs ?? 30_000)]);
    try {
      const response = await (options.fetcher ?? fetch)(endpoint, {
        method: 'POST', body, signal, redirect: 'manual',
        headers: signedHeaders(credentials, body)
      });
      return await decode(response, parsed.data);
    } catch (error) {
      const failure = error instanceof AssistantError ? error : uncertain();
      const wait = Math.max(1000, failure.retryAt - Date.now());
      // An inconclusive retry cannot rule out an earlier successful decision.
      if (ambiguous) throw new AssistantError('uncertain', undefined, failure.retryAt);
      ambiguous = failure.kind === 'uncertain';
      const retryable = ambiguous || (failure.kind === 'limited' && wait <= 4000);
      if (attempt || lifetime.aborted || !retryable) throw failure;
      await delay(wait, undefined, { signal: lifetime }).catch(() => { throw uncertain(); });
    }
  }
  throw uncertain();
}
