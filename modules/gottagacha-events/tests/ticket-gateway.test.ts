import { setImmediate as tick } from 'node:timers/promises';
import { ChannelType, GatewayIntentBits, type GatewayDispatchPayload } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { requiredIntents } from '../../../packages/core/src/module-commands.js';
import { installedDefinitions } from '../../../registry/definitions.js';
import { requestWakeScope, TicketWake } from '../tickets/gateway.js';
import type { Thread } from '../tickets/transport.js';

// Offline Gateway fixtures. All IDs, users and channels are synthetic.
const guildId = '111111111111111111', parentId = '222222222222222222', threadId = '333333333333333333';
const botId = '444444444444444444', userId = '555555555555555555', other = '666666666666666666';
const scope = { guildId, parentId, botId }, target = { guildId, parentId, threadId };
const binding = { DISCORD_APPLICATION_ID: botId, GG_STAFF_REQUEST_WAKE: [botId, guildId, parentId].join(':') };
const message = { guild_id: guildId, channel_id: threadId, author: { id: userId }, content: 'offline secret' };
const reaction = { guild_id: guildId, channel_id: threadId, user_id: userId, emoji: { id: null, name: '✅' }, message_author_id: botId };
const added = { ...reaction, member: { user: { id: userId } } };
const thread = { id: threadId, guildId, parentId, type: ChannelType.PublicThread };
const forum = { id: parentId, guildId, type: ChannelType.GuildForum };
const packet = (t: string, d: object) => ({ t, d, op: 0, s: 1 }) as GatewayDispatchPayload;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const channels = { fetch: vi.fn(async (id: string): Promise<{id: string; type: number; guildId: string; parentId?: string} | null> =>
    id === parentId ? forum : { ...thread, id }) };
  const users = { fetch: vi.fn(async (id: string) => ({ id, bot: false })) };
  const send = vi.fn<(target: Thread, signal: AbortSignal) => Promise<boolean>>().mockResolvedValue(true);
  const warn = vi.fn();
  const wake = new TicketWake(scope, { channels, users }, send, warn);
  const emit = (type = 'MESSAGE_CREATE', data: object = message, self = botId) => wake.handle(packet(type, data), self);
  return { channels, users, send, warn, wake, emit };
}

describe('staff forum Gateway signals', () => {
  it('adds the reaction intent only for an explicitly bound worker', () => {
    expect(requiredIntents(installedDefinitions(true))).not.toContain(GatewayIntentBits.GuildMessageReactions);
    expect(requestWakeScope(guildId, binding)).toEqual({ ...scope, intents: [GatewayIntentBits.GuildMessageReactions] });
    expect(requestWakeScope(other, binding)).toBeUndefined();
    expect(requestWakeScope(guildId, { ...binding, DISCORD_APPLICATION_ID: other })).toBeUndefined();
    for (const value of [undefined, '', 'enabled', botId + ':' + guildId, binding.GG_STAFF_REQUEST_WAKE + ':extra',
      [botId, guildId, guildId].join(':'), [botId, guildId, 'invalid'].join(':')]) {
      expect(requestWakeScope(guildId, { ...binding, GG_STAFF_REQUEST_WAKE: value })).toBeUndefined();
    }
  });

  it('resolves a pre-existing uncached public thread and its forum for ordinary messages and native replies', async () => {
    const f = fixture();
    const data = { ...message, get content(): never { throw Error('must not read message text'); } };
    f.emit('MESSAGE_CREATE', data);
    await tick();
    expect(f.channels.fetch.mock.calls).toEqual([[threadId], [parentId]]);
    expect(f.send).toHaveBeenCalledWith(target, expect.any(AbortSignal));
    f.emit('MESSAGE_CREATE', { ...message, type: 19, message_reference: { message_id: other } });
    await tick();
    expect(f.send).toHaveBeenCalledTimes(2);
    expect(f.users.fetch).not.toHaveBeenCalled();
  });

  it.each(['✅', '❌', '🗑', '🗑️'])('accepts human %s adds and verifies the user on removes or missing member data', async name => {
    const f = fixture(), emoji = { id: null, name };
    for (const [type, data] of [['MESSAGE_REACTION_ADD', added], ['MESSAGE_REACTION_REMOVE', reaction], ['MESSAGE_REACTION_ADD', reaction]] as const) {
      f.emit(type, { ...data, emoji }); await tick();
    }
    expect(f.users.fetch.mock.calls).toEqual([[userId], [userId]]);
    expect(f.send.mock.calls.map(([body]) => body)).toEqual([target, target, target]);
  });

  it('drops DMs, other guilds, bots, self, webhooks, edits, custom/other emoji and invalid identity before lookup', async () => {
    const f = fixture();
    for (const change of [{ guild_id: undefined }, { guild_id: other }, { author: { id: userId, bot: true } },
      { author: { id: botId } }, { author: { id: userId, system: true } }, { webhook_id: other },
      { channel_id: parentId }, { channel_id: 'bad' }, { author: {} }]) f.emit('MESSAGE_CREATE', { ...message, ...change });
    for (const change of [{ guild_id: null }, { guild_id: other }, { user_id: botId }, { user_id: undefined },
      { member: { user: { id: other } } }, { member: { user: { id: userId, bot: true } } },
      { emoji: { id: other, name: '✅' } }, { emoji: { name: '❤️' } }]) f.emit('MESSAGE_REACTION_ADD', { ...added, ...change });
    f.emit('MESSAGE_REACTION_REMOVE', { ...reaction, user_id: botId });
    f.emit('MESSAGE_REACTION_REMOVE_ALL', reaction);
    f.emit('MESSAGE_UPDATE'); f.emit('MESSAGE_CREATE', message, other);
    await tick();
    expect(f.channels.fetch).not.toHaveBeenCalled();
    expect(f.users.fetch).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  it('requires exact thread, forum, guild and user identity and fails closed on lookup errors', async () => {
    const f = fixture();
    for (const value of [null, { ...thread, id: other }, { ...thread, parentId: other }, { ...thread, guildId: other },
      { ...thread, type: ChannelType.GuildText }, { ...thread, type: ChannelType.PrivateThread }]) {
      f.channels.fetch.mockResolvedValueOnce(value); f.emit(); await tick();
    }
    for (const value of [null, { ...forum, id: other }, { ...forum, guildId: other }, { ...forum, type: ChannelType.GuildText }]) {
      f.channels.fetch.mockResolvedValueOnce(thread).mockResolvedValueOnce(value); f.emit(); await tick();
    }
    f.channels.fetch.mockRejectedValueOnce(Error(message.content)); f.emit(); await tick();
    f.users.fetch.mockResolvedValueOnce({ id: userId, bot: true }).mockResolvedValueOnce({ id: other, bot: false })
      .mockRejectedValueOnce(Error(message.content));
    for (let i = 0; i < 3; i++) { f.emit('MESSAGE_REACTION_REMOVE', reaction); await tick(); }
    expect(f.send).not.toHaveBeenCalled();
    expect(f.warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(f.warn.mock.calls)).not.toContain(message.content);
  });

  it('serializes a thread, preserves trailing activity during each send and lets another thread through', async () => {
    const f = fixture(), first = deferred<boolean>(), second = deferred<boolean>();
    f.send.mockReturnValueOnce(first.promise);
    f.emit(); await tick();
    f.emit('MESSAGE_REACTION_ADD', added); f.emit('MESSAGE_REACTION_REMOVE', reaction); f.emit();
    f.emit('MESSAGE_CREATE', { ...message, channel_id: other }); await tick();
    expect(f.send.mock.calls.map(([body]) => body.threadId)).toEqual([threadId, other]);
    f.send.mockReturnValueOnce(second.promise);
    first.resolve(true); await tick();
    expect(f.send).toHaveBeenCalledTimes(3);
    f.emit(); f.emit(); await tick();
    second.resolve(true); await tick();
    expect(f.send).toHaveBeenCalledTimes(4);
    expect(f.warn).not.toHaveBeenCalled();
  });

  it('aborts in-flight work and suppresses pending verification and trailing sends on lease loss or shutdown', async () => {
    const f = fixture(), first = deferred<boolean>(), lookup = deferred<typeof thread>();
    f.send.mockReturnValueOnce(first.promise);
    f.emit(); await tick(); f.emit(); await tick();
    f.channels.fetch.mockReturnValueOnce(lookup.promise);
    f.emit('MESSAGE_CREATE', { ...message, channel_id: other });
    f.wake.stop(); f.emit();
    expect(f.send.mock.calls[0]![1].aborted).toBe(true);
    first.resolve(false); lookup.resolve({ ...thread, id: other }); await tick();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.warn).not.toHaveBeenCalled();
  });
});
