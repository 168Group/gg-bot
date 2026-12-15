import { describe, expect, it, vi } from 'vitest';
import { ButtonStyle, ChannelType, MessageFlags, type Interaction, type Message } from 'discord.js';
import { ModuleHost } from '../packages/core/src/host.js';
import { readConfig } from '../packages/core/src/config.js';
import { dispatchModuleComponent, decodeCustomId, encodeCustomId, unavailableText, deniedText } from '../apps/bot/src/module-components.js';
import { dispatchModuleMessage } from '../apps/bot/src/module-messages.js';
import { exampleModule } from '../modules/example/bot.js';
import type { BotModule, BotModuleContext, ModuleComponentInteraction, ModuleMessage } from '../packages/module-sdk/src/server.js';
import type { ModuleState } from '../packages/module-sdk/src/browser.js';

const guildId = '100000000000000001', botId = '100000000000000002', userId = '100000000000000003';
const ownerId = '100000000000000004', adminRole = '100000000000000005', viewerRole = '100000000000000006';
const config = readConfig({ NODE_ENV: 'test', STORAGE_PROVIDER: 'postgres', DATABASE_URL: 'postgres://localhost/fixture',
  DISCORD_GUILD_ID: guildId, DASHBOARD_ORIGIN: 'http://localhost:3000', OWNER_USER_IDS: ownerId,
  DASHBOARD_ADMIN_ROLE_IDS: adminRole, DASHBOARD_VIEWER_ROLE_IDS: viewerRole });
const noMentions = { parse: [], repliedUser: false };
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

type Start = (context: BotModuleContext) => Promise<void>;
async function fixture(modules: Record<string, Start>) {
  const states = new Map<string, ModuleState>(Object.keys(modules).map(moduleId => [moduleId, { moduleId, enabled: true, appliedEnabled: false,
    settings: { greeting: 'Hello' }, appliedSettings: {}, desiredRevision: 1, appliedRevision: 0, applyError: null }]));
  const store = { getModule: vi.fn(async (id: string) => states.get(id)!), acknowledge: vi.fn(async () => {}), reject: vi.fn(async () => {}) };
  const logger = { info: vi.fn(), error: vi.fn() };
  const base = exampleModule(), stops: string[] = [];
  const list: BotModule[] = Object.entries(modules).map(([id, start]) => ({ ...base,
    manifest: { ...base.manifest, id, name: id, requiredIntents: ['GuildMessages', 'MessageContent'] }, commands: [], commandDefinitions: [], start,
    stop: async () => { stops.push(id); } }));
  const host = new ModuleHost(guildId, list, store, logger);
  await host.sync();
  return { host, store, logger, stops, async enabled(id: string, enabled: boolean) {
    const state = states.get(id)!; states.set(id, { ...state, enabled, desiredRevision: state.desiredRevision + 1 }); await host.sync();
  } };
}

interface FakeOptions {
  kind?: 'button' | 'modal'; customId?: string; guild?: string | null; channelId?: string; channelType?: number;
  author?: string; webhookId?: string | null; roles?: string[]; user?: string; userBot?: boolean; value?: string; fromMessage?: boolean;
}
function fake(options: FakeOptions = {}) {
  const kind = options.kind ?? 'button', channelId = options.channelId ?? 'events';
  const calls: { method: string; payload: unknown }[] = [];
  const record = (method: string) => vi.fn(async (payload?: unknown) => { calls.push({ method, payload }); });
  const source = { id: 'card-1', author: { id: options.author ?? botId }, webhookId: options.webhookId ?? null, channelId, edit: record('source.edit') };
  const interaction = {
    id: 'interaction-1', customId: options.customId ?? 'omo:events:approve', guildId: options.guild === undefined ? guildId : options.guild,
    channelId, channel: { type: options.channelType ?? ChannelType.GuildText },
    user: { id: options.user ?? userId, bot: options.userBot ?? false },
    member: { roles: options.roles ?? [guildId, 'role-a'] },
    message: kind === 'modal' && options.fromMessage === false ? null : source,
    isButton: () => kind === 'button', isModalSubmit: () => kind === 'modal', isFromMessage: () => options.fromMessage !== false,
    inGuild: () => (options.guild === undefined ? guildId : options.guild) !== null,
    fields: { getTextInputValue: () => options.value ?? 'answer' },
    reply: record('reply'), deferUpdate: record('deferUpdate'), update: record('update'), editReply: record('editReply'),
    followUp: record('followUp'), showModal: record('showModal')
  };
  return { interaction, calls, source };
}
function route(host: ModuleHost, interaction: unknown, extra: { available?: () => boolean; ackDeadlineMs?: number } = {}) {
  return dispatchModuleComponent(interaction as Interaction, { config, host, botId, available: extra.available ?? (() => true), ackDeadlineMs: extra.ackDeadlineMs ?? 2500 });
}
const subscription = { channelIds: () => ['events'], access: 'member' as const };

describe('module component IDs', () => {
  it('namespaces local IDs up to 60 characters and rejects invalid ones', () => {
    const local = 'a'.repeat(60);
    expect(encodeCustomId('events', local)).toBe(`omo:events:${local}`);
    expect(encodeCustomId('a'.repeat(32), local).length).toBeLessThanOrEqual(100);
    expect(decodeCustomId(`omo:events:${local}`)).toEqual({ moduleId: 'events', localId: local });
    expect(decodeCustomId('omo:events:edit:42')).toEqual({ moduleId: 'events', localId: 'edit:42' });
    expect(() => encodeCustomId('events', 'a'.repeat(61))).toThrow();
    expect(() => encodeCustomId('events', 'has space')).toThrow();
    expect(decodeCustomId('other:events:x')).toBeNull();
    expect(decodeCustomId('omo:Events:x')).toBeNull();
  });
});

describe('module component routing', () => {
  it('delivers a verified button with actor, guild, channel, payload roles and trusted source card', async () => {
    const seen: ModuleComponentInteraction[] = [];
    const { host } = await fixture({ events: async c => { c.onComponent(subscription, async event => { seen.push(event); await event.deferUpdate(); }); } });
    const { interaction, calls } = fake({ roles: [guildId, adminRole] });
    expect(await route(host, interaction)).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ kind: 'button', id: 'interaction-1', customId: 'approve', userId, guildId, channelId: 'events',
      channelType: 0, roleIds: [adminRole], messageId: 'card-1', access: 'admin' });
    expect(seen[0]!.value).toBeUndefined();
    expect(calls.map(c => c.method)).toEqual(['deferUpdate']);
  });

  it('delivers modal submissions with the answer, and never treats them as buttons', async () => {
    const seen: ModuleComponentInteraction[] = [];
    const { host } = await fixture({ events: async c => { c.onComponent(subscription, async event => {
      seen.push(event);
      await expect(event.showModal({ id: 'again', title: 'T', label: 'L', maxLength: 10 })).rejects.toThrow();
      await event.deferUpdate();
      await event.update({ content: '**Saved** <@&1> @everyone', buttons: [] });
    }); } });
    const { interaction, calls } = fake({ kind: 'modal', customId: 'omo:events:edit:7', value: 'Exact\nanswer' });
    await route(host, interaction);
    expect(seen[0]).toMatchObject({ kind: 'modal', customId: 'edit:7', value: 'Exact\nanswer', messageId: 'card-1' });
    expect(calls).toEqual([{ method: 'deferUpdate', payload: undefined },
      { method: 'editReply', payload: { content: '**Saved** <@&1> @everyone', components: [], allowedMentions: noMentions } }]);
  });

  it('opens a modal first from a button with one required paragraph field', async () => {
    const { host } = await fixture({ events: async c => { c.onComponent(subscription, async event => {
      await event.showModal({ id: 'edit:7', title: 'Edit details', label: 'Details', maxLength: 1000 });
      await expect(event.update({ buttons: [] })).rejects.toThrow();
      await expect(event.notice('x')).rejects.toThrow();
    }); } });
    const { interaction, calls } = fake({ customId: 'omo:events:open-edit' });
    await route(host, interaction);
    expect(calls.map(c => c.method)).toEqual(['showModal']);
    const modal = (calls[0]!.payload as { toJSON(): { custom_id: string; title: string; components: { components: Record<string, unknown>[] }[] } }).toJSON();
    expect(modal.custom_id).toBe('omo:events:edit:7');
    expect(modal.title).toBe('Edit details');
    expect(modal.components).toHaveLength(1);
    expect(modal.components[0]!.components[0]).toMatchObject({ custom_id: 'value', style: 2, required: true, max_length: 1000, label: 'Details' });
  });

  it('rejects modals after acknowledgement and invalid modal shapes', async () => {
    const errors: unknown[] = [];
    const { host } = await fixture({ events: async c => { c.onComponent(subscription, async event => {
      await event.showModal({ id: 'x', title: 'a'.repeat(46), label: 'L', maxLength: 10 }).catch(e => errors.push(e));
      await event.showModal({ id: 'x', title: 'T', label: 'L', maxLength: 4001 }).catch(e => errors.push(e));
      await event.deferUpdate();
      await event.showModal({ id: 'x', title: 'T', label: 'L', maxLength: 10 }).catch(e => errors.push(e));
    }); } });
    const { interaction, calls } = fake();
    await route(host, interaction);
    expect(errors).toHaveLength(3);
    expect(calls.map(c => c.method)).toEqual(['deferUpdate']);
  });

  it('isolates namespaces: each module only receives its own IDs and foreign IDs are left alone', async () => {
    const a = vi.fn(async () => {}), b = vi.fn(async () => {});
    const { host } = await fixture({ events: async c => { c.onComponent(subscription, a); }, other: async c => { c.onComponent(subscription, b); } });
    await route(host, fake({ customId: 'omo:other:approve' }).interaction);
    expect(a).not.toHaveBeenCalled(); expect(b).toHaveBeenCalledTimes(1);
    const unowned = fake({ customId: 'legacy-button' });
    expect(await route(host, unowned.interaction)).toBe(false);
    expect(unowned.calls).toEqual([]);
    const missing = fake({ customId: 'omo:absent:approve' });
    await route(host, missing.interaction);
    expect(missing.calls).toEqual([{ method: 'reply', payload: { content: unavailableText, flags: MessageFlags.Ephemeral, allowedMentions: noMentions } }]);
  });

  it('drops DMs, other guilds, bots, webhooks, foreign authors and modals without a source card', async () => {
    const handler = vi.fn(async () => {});
    const { host } = await fixture({ events: async c => { c.onComponent(subscription, handler); } });
    for (const options of [{ guild: null }, { guild: '999' }, { userBot: true }, { webhookId: 'hook' }, { author: '555' },
      { kind: 'modal' as const, fromMessage: false }]) {
      const { interaction, calls } = fake(options);
      expect(await route(host, interaction)).toBe(true);
      expect(calls).toEqual([]);
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers stale, disabled, unsubscribed, non-text and unavailable interactions without calling the module', async () => {
    const handler = vi.fn(async () => {});
    const f = await fixture({ events: async c => { c.onComponent({ channelIds: () => ['events'], access: 'admin' }, handler); } });
    const expectUnavailable = async (options: FakeOptions, extra = {}, text = unavailableText) => {
      const { interaction, calls } = fake(options);
      await route(f.host, interaction, extra);
      expect(calls).toEqual([{ method: 'reply', payload: { content: text, flags: MessageFlags.Ephemeral, allowedMentions: noMentions } }]);
    };
    await expectUnavailable({ roles: ['role-a'] }, {}, deniedText);
    await expectUnavailable({ channelId: 'general', roles: [adminRole] });
    await expectUnavailable({ channelType: ChannelType.PublicThread, roles: [adminRole] });
    await expectUnavailable({ roles: [adminRole] }, { available: () => false });
    await f.enabled('events', false);
    await expectUnavailable({ roles: [adminRole] });
    expect(handler).not.toHaveBeenCalled();
  });

  it('acknowledges immediately even while the serialized host queue is busy', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const order: string[] = [];
    const { host } = await fixture({ events: async c => {
      c.onMessage({ channelIds: () => ['events'], access: 'member' }, async () => { await gate; order.push('message'); });
      c.onComponent(subscription, async event => { await event.deferUpdate(); order.push('component'); });
    } });
    const queued = host.message({ guildId, userId, channelId: 'events', access: null, options: {}, id: 'm', content: 'x', reply: async () => {} });
    await tick();
    const { interaction, calls } = fake();
    await route(host, interaction);
    expect(calls.map(c => c.method)).toEqual(['deferUpdate']);
    expect(order).toEqual(['component']);
    release(); await queued;
    expect(order).toEqual(['component', 'message']);
  });

  it('auto-defers slow handlers, then allows updates and ephemeral notices', async () => {
    const { host } = await fixture({ events: async c => { c.onComponent(subscription, async event => {
      await tick(40);
      await event.update({ buttons: [{ id: 'done', label: 'Done', style: 'success' }] });
      await event.notice('Saved <@123>.');
    }); } });
    const { interaction, calls } = fake();
    await route(host, interaction, { ackDeadlineMs: 5 });
    expect(calls.map(c => c.method)).toEqual(['deferUpdate', 'editReply', 'followUp']);
    const edit = calls[1]!.payload as { content?: string; components: { toJSON(): { components: Record<string, unknown>[] } }[]; allowedMentions: unknown };
    expect(edit.content).toBeUndefined();
    expect(edit.components[0]!.toJSON().components[0]).toMatchObject({ custom_id: 'omo:events:done', label: 'Done', style: ButtonStyle.Success });
    expect(edit.allowedMentions).toEqual(noMentions);
    expect(calls[2]!.payload).toEqual({ content: 'Saved <@123>.', flags: MessageFlags.Ephemeral, allowedMentions: noMentions });
  });

  it('responds directly when fast, edits the card after a notice, and acknowledges silent handlers', async () => {
    let mode = 'update';
    const { host } = await fixture({ events: async c => { c.onComponent(subscription, async event => {
      if (mode === 'update') await event.update({ content: 'Exact', buttons: [] });
      if (mode === 'notice') { await event.notice('Only you'); await event.update({ buttons: [] }); }
    }); } });
    let f = fake(); await route(host, f.interaction);
    expect(f.calls.map(c => c.method)).toEqual(['update']);
    mode = 'notice'; f = fake(); await route(host, f.interaction);
    expect(f.calls.map(c => c.method)).toEqual(['reply', 'source.edit']);
    mode = 'silent'; f = fake(); await route(host, f.interaction);
    expect(f.calls.map(c => c.method)).toEqual(['deferUpdate']);
  });

  it('rejects inexact or invalid cards instead of truncating them', async () => {
    const errors: unknown[] = [];
    const { host } = await fixture({ events: async c => { c.onComponent(subscription, async event => {
      for (const card of [{ content: 'x'.repeat(2001), buttons: [] }, { content: '', buttons: [] },
        { buttons: Array.from({ length: 26 }, (_, i) => ({ id: `b${i}`, label: 'B', style: 'primary' as const })) },
        { buttons: [{ id: 'a', label: 'A', style: 'primary' as const }, { id: 'a', label: 'B', style: 'primary' as const }] },
        { buttons: [{ id: 'a', label: 'x'.repeat(81), style: 'primary' as const }] },
        { buttons: [{ id: 'a', label: 'A', style: 'link' as never }] }]) await event.update(card).catch(e => errors.push(e));
    }); } });
    const { interaction, calls } = fake();
    await route(host, interaction);
    expect(errors).toHaveLength(6);
    expect(calls.map(c => c.method)).toEqual(['deferUpdate']);
  });

  it('isolates handler failures and logs no content or error text', async () => {
    const { host, logger } = await fixture({ events: async c => { c.onComponent(subscription, async event => { throw new Error(`secret ${event.value}`); }); } });
    const { interaction, calls } = fake({ kind: 'modal', value: 'private answer' });
    await route(host, interaction);
    expect(calls.map(c => c.method)).toEqual(['deferUpdate']);
    expect(logger.error.mock.calls).toEqual([['events: component handler failed']]);
    expect(host.failures).toBe(1);
  });

  it('rejects duplicate registrations and cleans up on disable after draining in-flight handlers', async () => {
    const duplicate = await fixture({ events: async c => { c.onComponent(subscription, async () => {}); c.onComponent(subscription, async () => {}); } });
    expect(duplicate.store.reject).toHaveBeenCalled();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const finished: string[] = [];
    const f = await fixture({ events: async c => { c.onComponent(subscription, async event => { await event.deferUpdate(); await gate; finished.push('handler'); }); } });
    const running = route(f.host, fake().interaction);
    await tick();
    const disabling = f.enabled('events', false);
    await tick();
    expect(f.stops).toEqual([]);
    const late = fake(); await route(f.host, late.interaction);
    expect(late.calls[0]!.payload).toMatchObject({ content: unavailableText });
    release(); await running; await disabling;
    expect(finished).toEqual(['handler']); expect(f.stops).toEqual(['events']);
  });
});

describe('module message cards and role metadata', () => {
  function gatewayMessage(roles: string[]) {
    const reply = vi.fn<(payload: unknown) => Promise<{ id: string }>>(async () => ({ id: 'card-9' }));
    const member = { id: userId, guild: { id: guildId }, roles: { cache: new Map(roles.map(role => [role, {}])) } };
    const message = { id: 'message', guildId, guild: { id: guildId, members: { fetch: vi.fn(async () => member) } }, author: { id: userId, bot: false },
      channelId: 'events', channel: { type: ChannelType.GuildText }, content: 'hello', webhookId: null, reply };
    return { message: message as unknown as Message, reply };
  }

  it('exposes fresh role IDs and channel type, and namespaces cards per module with no mentions', async () => {
    const seen: ModuleMessage[] = [];
    const { host } = await fixture({ events: async c => {
      c.onComponent(subscription, async () => {});
      c.onMessage({ channelIds: () => ['events'], access: 'member' }, async message => {
        seen.push(message);
        expect(await message.replyCard!({ content: '**Event** <@&1>', buttons: [{ id: 'join', label: 'Join', style: 'primary' }] })).toEqual({ id: 'card-9' });
      });
    }, other: async c => {
      c.onMessage({ channelIds: () => ['events'], access: 'member' }, async message => {
        await expect(message.replyCard!({ content: 'x', buttons: [] })).rejects.toThrow('Register a component handler');
      });
    } });
    const { message, reply } = gatewayMessage([guildId, 'role-a', 'role-b']);
    await dispatchModuleMessage(message, { config, host, botId, available: () => true });
    expect(seen[0]).toMatchObject({ roleIds: ['role-a', 'role-b'], channelType: 0 });
    expect('sendCard' in seen[0]!).toBe(false);
    expect(reply).toHaveBeenCalledTimes(1);
    const payload = reply.mock.calls[0]![0] as { content: string; components: { toJSON(): { components: Record<string, unknown>[] } }[]; allowedMentions: unknown };
    expect(payload.content).toBe('**Event** <@&1>');
    expect(payload.allowedMentions).toEqual(noMentions);
    expect(payload.components[0]!.toJSON().components[0]).toMatchObject({ custom_id: 'omo:events:join' });
  });

  it('keeps plain replies unchanged and does not offer cards to legacy callers', async () => {
    const replies: string[] = [], cards: unknown[] = [];
    const { host } = await fixture({ events: async c => {
      c.onMessage({ channelIds: () => ['events'], access: 'member' }, async message => { cards.push(message.replyCard); await message.reply('x'.repeat(2500)); });
    } });
    await host.message({ guildId, userId, channelId: 'events', access: null, options: {}, id: 'm', content: 'hello', reply: async text => { replies.push(text); } });
    expect(replies).toEqual(['x'.repeat(2500)]);
    expect(cards).toEqual([undefined]);
    const { message, reply } = gatewayMessage([guildId]);
    await dispatchModuleMessage(message, { config, host, botId, available: () => true });
    expect(reply).toHaveBeenCalledWith({ content: 'x'.repeat(2000), allowedMentions: noMentions });
  });
});
