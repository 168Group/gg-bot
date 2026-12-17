import { setTimeout as delay } from 'node:timers/promises';
import type { BotModuleContext } from '../../../packages/module-sdk/src/server.js';
import { assistantCredentials, readJson, signedHeaders } from '../assistant/transport.js';
import { discordId } from '../definition.js';

const origin = 'https://www.gottagacha.com';
const endpoint = origin + '/api/v1/discord/event-requests/wake';
export type Thread = { guildId: string; parentId: string; threadId: string };

function retryAt(response: Response) {
  const value = response.headers.get('retry-after')?.trim() ?? '';
  const time = /^\d+(\.\d+)?$/.test(value) ? Date.now() + Math.ceil(Number(value) * 1000) : Date.parse(value);
  return Number.isFinite(time) ? time : Date.now() + 60_000;
}

/** Acknowledges a wake only. The website alone reads the thread and acts on it. */
export function ticketSender(secrets: BotModuleContext['secrets'], fetcher = fetch) {
  let limitedUntil = 0;
  return async ({ guildId, parentId, threadId }: Thread, stop: AbortSignal): Promise<boolean> => {
    if (stop.aborted || ![guildId, parentId, threadId].every(id => discordId.safeParse(id).success)) return false;
    const body = Buffer.from(JSON.stringify({ op: 'ticket_wake', guildId, parentId, threadId }), 'utf8');
    const lifetime = AbortSignal.any([stop, AbortSignal.timeout(80_000)]);
    const credentials = await assistantCredentials(secrets).catch(() => null);
    if (!credentials || credentials.origin !== origin) return false;
    let next = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      // A 429 also gates new threads and trailing notifications. Long outages fall back to cron.
      while (!lifetime.aborted && Math.max(next, limitedUntil) > Date.now()) {
        const wait = Math.max(next, limitedUntil) - Date.now();
        if (wait > 60_000) return false;
        await delay(wait, undefined, { signal: lifetime }).catch(() => {});
      }
      if (lifetime.aborted) return false;
      next = 0;
      try {
        const response = await fetcher(endpoint, {
          method: 'POST', body, headers: signedHeaders(credentials, body), redirect: 'manual',
          signal: AbortSignal.any([lifetime, AbortSignal.timeout(25_000)])
        });
        if (response.status === 200) {
          const result = await readJson(response, 4096);
          return !!result && typeof result === 'object' && 'ok' in result && result.ok === true;
        }
        if (response.status === 429) limitedUntil = Math.max(limitedUntil, retryAt(response));
        await response.body?.cancel().catch(() => {});
        if (response.status === 409) next = Date.now() + 1000;
        else if (response.status !== 429 && response.status < 500) return false;
      } catch {
        // Never surface headers, bodies, error objects or request identifiers.
      }
      if (!next) next = Date.now() + 1000 * (attempt + 1);
    }
    return false;
  };
}
