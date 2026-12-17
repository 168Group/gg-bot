import { ChannelType, GatewayIntentBits, type GatewayDispatchPayload } from 'discord.js';
import { discordId } from '../definition.js';
import type { Thread } from './transport.js';

type Scope = { botId: string; guildId: string; parentId: string };
type Channel = { id: string; type: number; guildId?: string; parentId?: string | null };
type Directory = {
  channels: { fetch(id: string): Promise<Channel | null> };
  users: { fetch(id: string): Promise<{ id: string; bot: boolean; system?: boolean }> };
};
type Send = (thread: Thread, signal: AbortSignal) => Promise<boolean>;
const validId = (id: unknown) => discordId.safeParse(id).success;

/** Worker-only opt-in. Neither installing Events nor enabling scheduling opts in a guild. */
export function requestWakeScope(guildId: string, env: NodeJS.ProcessEnv = process.env) {
  const parts = env.GG_STAFF_REQUEST_WAKE?.split(':');
  if (!parts || parts.length !== 3 || !parts.every(validId) || new Set(parts).size !== 3) return;
  const [botId, guild, parentId] = parts;
  if (!botId || !parentId || botId !== env.DISCORD_APPLICATION_ID || guild !== guildId) return;
  return { botId, guildId, parentId, intents: [GatewayIntentBits.GuildMessageReactions] };
}

// Extract only routing metadata synchronously. Never hold the raw message during a lookup.
function candidate(packet: GatewayDispatchPayload, scope: Scope) {
  if (packet.t === 'MESSAGE_CREATE') {
    const { guild_id, channel_id, webhook_id, author } = packet.d;
    if (guild_id !== scope.guildId || webhook_id || !author || author.bot || author.system
      || author.id === scope.botId || !validId(author.id)) return;
    return { threadId: channel_id };
  }
  if (packet.t !== 'MESSAGE_REACTION_ADD' && packet.t !== 'MESSAGE_REACTION_REMOVE') return;
  const { guild_id, channel_id, user_id, emoji } = packet.d;
  if (guild_id !== scope.guildId || user_id === scope.botId || !validId(user_id)
    || !emoji || emoji.id != null || !/^(?:✅|❌|🗑)[\uFE0E\uFE0F]?$/u.test(emoji.name ?? '')) return;
  const user = packet.t === 'MESSAGE_REACTION_ADD' ? packet.d.member?.user : undefined;
  if (user && (user.id !== user_id || user.bot || user.system)) return;
  // Removes have no member. Never infer the reactor from the author of the target post.
  return { threadId: channel_id, verifyUser: user ? undefined : user_id };
}

export class TicketWake {
  private readonly controller = new AbortController();
  private readonly checking = new Map<string, Promise<boolean>>();
  private readonly running = new Map<string, { again: boolean }>();
  private lookups = 0;

  constructor(private readonly scope: Scope, private readonly directory: Directory,
    private readonly send: Send, private readonly warn: (text: string) => void) {}

  active(botId: string | undefined) {
    return !this.controller.signal.aborted && botId === this.scope.botId;
  }

  handle(packet: GatewayDispatchPayload, botId: string | undefined) {
    if (!this.active(botId)) return;
    const event = candidate(packet, this.scope);
    if (!event || !validId(event.threadId) || event.threadId === this.scope.parentId || this.lookups >= 64) return;
    void this.verify(event.threadId, event.verifyUser);
  }

  private async inForum(id: string) {
    // discord.js resolves cached objects first and fetches missing channels over REST.
    // No message fetch or thread join is needed, even for threads predating this worker.
    const thread = await this.directory.channels.fetch(id);
    if (!thread || thread.id !== id || thread.type !== ChannelType.PublicThread
      || thread.guildId !== this.scope.guildId || thread.parentId !== this.scope.parentId) return false;
    const parent = await this.directory.channels.fetch(this.scope.parentId);
    return parent?.type === ChannelType.GuildForum && parent.id === this.scope.parentId && parent.guildId === this.scope.guildId;
  }

  private async verify(threadId: string, verifyUser?: string) {
    this.lookups++;
    try {
      let check = this.checking.get(threadId);
      if (!check) {
        check = this.inForum(threadId).finally(() => this.checking.delete(threadId));
        this.checking.set(threadId, check);
      }
      if (!await check || this.controller.signal.aborted) return;
      if (verifyUser) {
        const user = await this.directory.users.fetch(verifyUser);
        if (user.id !== verifyUser || user.bot !== false || user.system) return;
      }
      if (!this.controller.signal.aborted) void this.notify(threadId);
    } catch {
      if (!this.controller.signal.aborted) this.warn('Forum activity verification unavailable. Scheduled polling remains active.');
    } finally { this.lookups--; }
  }

  private async notify(threadId: string) {
    const active = this.running.get(threadId);
    if (active) { active.again = true; return; }
    if (this.running.size >= 32) return; // Bound work during outages. Cron is the durable fallback.
    const state = { again: false };
    this.running.set(threadId, state);
    const { guildId, parentId } = this.scope;
    const { signal } = this.controller;
    try {
      do {
        state.again = false;
        const ok = await this.send({ guildId, parentId, threadId }, signal).catch(() => false);
        if (!ok && !signal.aborted) this.warn('Forum wake unavailable. Scheduled polling remains active.');
      } while (state.again && !signal.aborted);
    } finally { this.running.delete(threadId); }
  }

  stop() { this.controller.abort(); }
}
