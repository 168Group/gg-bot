import { setImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../../../packages/core/src/access.js';
import type { ModulePackageServices } from '../../../packages/core/src/module-package.js';
import { defaultLoggingSettings } from '../../logging/shared/settings.js';
import { createBot } from '../bot.js';
import { definition, settingsSchema } from '../definition.js';
import type { BotModuleContext, ModuleButton, ModuleComponentInteraction, ModuleMessage } from '../../../packages/module-sdk/src/server.js';
import { staffIntent } from '../assistant/intent.js';

// Synthetic Discord and signed-route fixtures only.
const guildId = '111111111111111111', channelId = '222222222222222222', userId = '333333333333333333';
const writer = '666666666666666666', messageId = '777777777777777777';
const assistant = { guildId, channelId, writerRoleIds: [writer] };
const settings = { mode: 'disconnected', staffChannelIds: [], assistant };
const member = { guildId, channelId, userId, roleIds: [writer], channelType: 0 };
const actionId = 'bd3492de-bca1-4b67-8925-4ac29dd2454b', nextId = 'a2345678-abcd-4abc-8def-123456789abc';
const original = 'Create a public Smash night every other Friday from March 5 through May 28 2027, 6 to 9 pm, tabletop.';
const preview = (extra = {}) => ({ kind: 'preview', text: 'Create PUBLIC event\nTitle: Smash night\n@everyone <@123> · **Friday**',
  canConfirm: true, actionId, expiresAt: new Date(Date.now() + 600000).toISOString(), ...extra });
const confirmed = { kind: 'confirmed', text: 'Private event created. Reference: ' + nextId, eventId: nextId, url: null };
const schedule = { kind: 'schedule', date: '2027-03-05', messages: ['Detroit time · Sample', '18:00 · Smash night @here'] };
const source = { guildId, channelId, actorId: userId };
const secrets: Record<string, string> = { GG_ASSISTANT_ORIGIN: 'https://fixture.invalid',
  GG_ASSISTANT_API_KEY: 'gg_test_' + 'd'.repeat(64), GG_EVENTS_SIGNING_SECRET: 'fixture-only-secret-32-characters' };

async function fixture() {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(preview()));
  const response = (body: unknown, status = 200) => fetcher.mockResolvedValueOnce(Response.json(body, { status }));
  const sent = () => fetcher.mock.calls.map(([, init]) => JSON.parse(String(init!.body)));
  const get = vi.fn(async (name: string) => secrets[name]!);
  const records = new Map<string, unknown>();
  const put = vi.fn(async (id: string, value: unknown) => {
    if (records.has(id)) throw new HttpError(409, 'REVISION_CONFLICT', 'Replay');
    records.set(id, value);
  });
  const state = { enabled: true, appliedEnabled: true, appliedRevision: 3, desiredRevision: 3 };
  const logging = { enabled: false, appliedEnabled: false, settings: defaultLoggingSettings, appliedSettings: defaultLoggingSettings };
  const getModule = vi.fn(async (id: string) => id === 'logging' ? logging : state);
  const validateDestination = vi.fn(), logger = { info: vi.fn(), error: vi.fn() };
  const bot = createBot({ store: { getModule }, validateDestination } as unknown as ModulePackageServices, vi.fn(), fetcher);
  let handle!: (e: ModuleComponentInteraction) => Promise<void>, receive!: (m: ModuleMessage) => Promise<void>;
  let channels!: () => string[];
  const context: BotModuleContext = {
    guildId, settings, revision: 3, logger, data: { put: async (key, value) => { await put(key, value); return { key, value, revision: 1, updatedAt: new Date().toISOString() }; }, get: vi.fn(), list: vi.fn(), delete: vi.fn() }, secrets: { get },
    onObservation: vi.fn(), secret: vi.fn(), jobs: { enqueue: vi.fn() }, onJob: vi.fn(), onCommand: vi.fn(), onBotMention: vi.fn(), track: vi.fn(),
    onMessage(sub, fn) { channels = sub.channelIds; receive = fn; },
    onComponent(_sub, fn) { handle = fn; }
  };
  await bot.start(context);
  const reply = vi.fn(), replyCard = vi.fn<(input: { content: string; buttons: ModuleButton[] }) => Promise<{ id: string }>>().mockResolvedValue({ id: messageId });
  const send = async (change: Partial<ModuleMessage> = {}) => {
    await receive({ ...member, access: null, options: {}, id: '444444444444444444', content: original, reply, replyCard, ...change });
    await setImmediate(); // module work deliberately runs outside the host message queue
  };
  let sequence = 555555555555555555n;
  const event = (customId: string, change: Partial<ModuleComponentInteraction> = {}) => ({
    ...member, access: null, kind: 'button' as const, customId, id: String(sequence++), messageId, ...change,
    showModal: vi.fn<ModuleComponentInteraction['showModal']>().mockResolvedValue(undefined), deferUpdate: vi.fn().mockResolvedValue(undefined),
    update: vi.fn<ModuleComponentInteraction['update']>().mockResolvedValue(undefined), notice: vi.fn().mockResolvedValue(undefined)
  });
  return { fetcher, sent, get, response, event, handle, send, channels, validateDestination, reply, replyCard, bot, state, logging, logger, records };
}
afterEach(() => { vi.useRealTimers(); });

describe('staff assistant opt-in and reads', () => {
  it('keeps upgraded installations off and rejects @everyone, malformed roles and fixture access', () => {
    const old = { mode: 'api-readonly', staffChannelIds: [channelId] };
    expect(definition.settingsMigrations[2](old)).toEqual(old);
    for (const ids of [[], [guildId], [writer, writer], ['bad']]) {
      expect(settingsSchema.safeParse({ ...settings, assistant: { ...assistant, writerRoleIds: ids } }).success).toBe(false);
    }
    expect(settingsSchema.safeParse({ ...settings, mode: 'fixtures' }).success).toBe(false);
  });
  it('accepts deliberate whole questions and explicit proposals, never incidental keywords', () => {
    for (const question of ["What's on today?", 'What events do we have tomorrow?', 'Today’s schedule', 'events: tomorrow', 'List events on 2027-03-05']) {
      expect(staffIntent(question)?.kind).toBe('schedule');
    }
    for (const text of [original, 'Event: Create Smash night on Friday', 'Create a private booking']) expect(staffIntent(text)?.kind).toBe('draft');
    expect(staffIntent('<@111111111111111111> Events tomorrow?', true)?.text).toBe('Events tomorrow?');
    expect(staffIntent('<@111111111111111111> Events tomorrow?', false)).toBeNull();
    for (const text of ['Create a private ticket tomorrow', 'event: add a support ticket', 'Create a public channel for Friday',
      'WhoComing tournament: Are we meeting tomorrow?', 'Discuss WhoComing tournament: Create a public event']) expect(staffIntent(text)).toBeNull();
    for (const text of ['create a private chat', 'create a public channel', 'today', 'I will be at events tomorrow', 'Can I create a party?', 'create a ticket please', 'events tomorrow and my notes', 'event: whatever', 'Confirm', 'Cancel', 'edit: food', 'event: confirm']) expect(staffIntent(text)).toBeNull();
  });
  it('passes the exact staging tournament request and review only through the writer workflow', async () => {
    const f = await fixture();
    const content = 'WhoComing tournament: Create a public Sample Cup on May 1 2027, 6 to 9 pm, tabletop, capacity 2.';
    const text = 'Create PUBLIC event\nWhoComing TEST tournament\nTitle: Sample Cup\nCapacity: 2';
    await f.send({ content, roleIds: [] });
    expect(f.fetcher).not.toHaveBeenCalled();
    f.response(preview({ text })); await f.send({ content });
    expect(f.sent()).toEqual([{ op: 'message', ...source, requestId: '444444444444444444', text: content }]);
    expect(f.replyCard.mock.calls[0]![0].content).toBe(text);
    expect(String(f.fetcher.mock.calls[0]![0])).toBe('https://fixture.invalid/api/v1/discord/events');
  });
  it('sends no other channels, threads, DMs, other guilds or conversation, and makes no private credential lookup', async () => {
    const f = await fixture();
    expect(f.channels()).toEqual([channelId]); expect(f.validateDestination).toHaveBeenCalledWith(channelId);
    for (const change of [{ channelId: '888888888888888888' }, { channelId: null }, { guildId: '999999999999999999' }, { channelType: 11 },
      { content: 'Confirm' }, { content: 'hello' }, { id: 'bad' }, { channelType: undefined }]) await f.send(change);
    expect(f.get).not.toHaveBeenCalled(); expect(f.records.size).toBe(0); expect(f.reply).not.toHaveBeenCalled();
    await expect(f.bot.applySettings({ ...settings, assistant: { ...assistant, guildId: userId } }, 4)).rejects.toThrow('connected server');
  });
  it('serves a reader the ordered schedule, ignores replays, and rejects an owner without a writer role', async () => {
    const f = await fixture();
    f.response(schedule);
    await f.send({ roleIds: [], access: 'owner' });
    expect(f.reply).toHaveBeenCalledWith(expect.stringContaining('writer role')); expect(f.get).not.toHaveBeenCalled();
    f.reply.mockClear();
    for (let i = 0; i < 2; i++) await f.send({ roleIds: [], content: 'Events today?' });
    expect(f.reply.mock.calls.flat()).toEqual(schedule.messages); expect(f.replyCard).not.toHaveBeenCalled();
    expect(f.sent()).toEqual([{ op: 'message', ...source, requestId: '444444444444444444', text: 'Events today?' }]);
    expect(f.get.mock.calls.flat()).toEqual(Object.keys(secrets));
    expect([...f.records.values()]).toEqual([{ received: true }]);
  });
  it('cannot start a draft without a card reply or role metadata and never exposes an unexpected draft to a reader', async () => {
    const f = await fixture();
    await f.send({ replyCard: undefined }); await f.send({ roleIds: undefined });
    expect(f.fetcher).not.toHaveBeenCalled();
    await f.send({ roleIds: [], content: 'Events tomorrow?' });
    expect(f.replyCard).not.toHaveBeenCalled(); expect(JSON.stringify(f.reply.mock.calls)).not.toContain('Smash');
  });
  it('checks current settings and independent message logging before forwarding', async () => {
    const f = await fixture();
    f.state.desiredRevision++; await f.send();
    f.state.desiredRevision--; f.logging.appliedEnabled = true; await f.send({ id: '888888888888888888' });
    expect(f.fetcher).not.toHaveBeenCalled(); expect(f.get).not.toHaveBeenCalled();
    f.logging.appliedSettings = { ...defaultLoggingSettings, excludedChannelIds: [channelId] };
    await f.send({ id: '999999999999999999' }); expect(f.fetcher).toHaveBeenCalledOnce();
  });
});

describe('staff-only Discord controls', () => {
  it('binds the exact preview to the original actor, channel, message, role and action, even after role loss', async () => {
    const f = await fixture();
    await f.send();
    const shown = f.replyCard.mock.calls[0]![0];
    expect(shown.content).toBe(preview().text);
    expect(shown.buttons.map(b => b.id)).toEqual(['edit:', 'confirm:', 'cancel:'].map(prefix => prefix + actionId));
    expect(f.sent()[0]).toEqual({ op: 'message', ...source, requestId: '444444444444444444', text: original });
    for (const change of [{ roleIds: [] }, { userId: writer }, { guildId: writer }, { channelId: writer }, { messageId: writer },
      { channelType: 11 }, { customId: 'confirm:' + nextId }, { kind: 'modal' as const, value: 'Confirm' }]) {
      const e = f.event('confirm:' + actionId, change);
      await f.handle(e); expect(e.notice).toHaveBeenCalledOnce(); expect(e.update).not.toHaveBeenCalled();
    }
    for (const op of ['edit', 'cancel']) {
      const e = f.event(op + ':' + actionId, { roleIds: [] }); await f.handle(e);
      expect(e.showModal).not.toHaveBeenCalled(); expect(e.notice).toHaveBeenCalledOnce();
    }
    expect(f.fetcher).toHaveBeenCalledOnce();
  });
  it('allows only one concurrent decision and renders a private receipt without making a link', async () => {
    const f = await fixture(); await f.send();
    const first = f.event('confirm:' + actionId), other = f.event('confirm:' + actionId);
    f.response(confirmed);
    await Promise.all([f.handle(first), f.handle(other)]);
    expect(first.deferUpdate.mock.invocationCallOrder[0]).toBeLessThan(f.fetcher.mock.invocationCallOrder[1]!);
    expect(other.notice).toHaveBeenCalledOnce();
    expect(first.update).toHaveBeenCalledWith({ content: confirmed.text, buttons: [] });
    expect(f.sent()[1]).toEqual({ op: 'confirm', ...source, requestId: '555555555555555555', actionId });
    await f.handle(f.event('confirm:' + actionId)); expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.stringify([...f.records.values()])).not.toContain(nextId);
  });
  it('requires an opened Answer modal, then replaces revisions, checks roles on submit and rejects stale edits', async () => {
    const f = await fixture();
    f.response(preview({ kind: 'clarification', canConfirm: false, text: 'Which day?' })); await f.send();
    expect(f.replyCard.mock.calls[0]![0].buttons.map(b => b.label)).toEqual(['Answer', 'Cancel']);
    await f.handle(f.event('confirm:' + actionId)); await f.handle(f.event('edit:' + actionId));
    const ask = f.event('answer:' + actionId); await f.handle(ask);
    expect(ask.deferUpdate).not.toHaveBeenCalled();
    const modal = ask.showModal.mock.calls[0]![0];
    expect(modal.maxLength).toBe(2000); expect(modal.id.length).toBeLessThanOrEqual(60);
    const answer = { kind: 'modal' as const, value: 'Friday' };
    await f.handle(f.event(modal.id, { ...answer, roleIds: [] }));
    expect(f.fetcher).toHaveBeenCalledOnce();
    const submit = f.event(modal.id, answer);
    const replacement = preview({ actionId: nextId, text: 'Revised proposal' });
    f.response(replacement); await f.handle(submit);
    expect(f.sent()[1]).toEqual({ op: 'message', text: 'Friday', ...source, requestId: submit.id, actionId });
    expect(submit.update.mock.calls[0]![0]).toMatchObject({ content: replacement.text });
    expect(submit.update.mock.calls[0]![0].buttons.every(b => b.id.endsWith(nextId))).toBe(true);
    await f.handle(submit); await f.handle(f.event('cancel:' + actionId));
    const edit = f.event('edit:' + nextId); await f.handle(edit);
    const editId = edit.showModal.mock.calls[0]![0].id;
    const edited = f.event(editId, { kind: 'modal', value: 'Confirm' });
    f.response(preview({ canConfirm: false, actionId: '3db2af1d-82aa-4529-999b-2aede1a78d9b' })); await f.handle(edited);
    expect(f.sent()[2]).toEqual({ op: 'message', text: 'Confirm', ...source, requestId: edited.id, actionId: nextId });
    expect(edited.update.mock.calls[0]![0].buttons.map(b => b.label)).toEqual(['Edit', 'Cancel']);
    await f.handle(f.event('confirm:' + nextId)); expect(f.fetcher).toHaveBeenCalledTimes(3);
  });
  it('never confirms a blocked preview and cancels it once', async () => {
    const f = await fixture(); f.response(preview({ canConfirm: false })); await f.send();
    await f.handle(f.event('confirm:' + actionId));
    const cancel = f.event('cancel:' + actionId); f.response({ kind: 'cancelled', text: 'Draft cancelled.' });
    await f.handle(cancel); await f.handle(f.event('cancel:' + actionId));
    expect(f.sent().slice(1)).toEqual([{ op: 'cancel', ...source, requestId: cancel.id, actionId }]);
    expect(cancel.update).toHaveBeenCalledWith({ content: 'Draft cancelled.', buttons: [] });
  });
  it.each([404, 409, 410])('removes stale controls on HTTP %i', async status => {
    const f = await fixture(); await f.send();
    const e = f.event('confirm:' + actionId); f.response({ error: { code: 'stale', message: 'private' } }, status);
    await f.handle(e);
    expect(e.update).toHaveBeenCalledWith({ buttons: [] }); expect(e.notice).toHaveBeenCalledWith(expect.stringContaining('fresh proposal'));
    await f.handle(f.event('confirm:' + actionId)); expect(f.fetcher).toHaveBeenCalledTimes(2);
  });
  it('honors local expiry even if the website sends a longer expiry', async () => {
    const f = await fixture(); vi.useFakeTimers({ toFake: ['Date'] });
    f.response(preview({ expiresAt: new Date(Date.now() + 3600000).toISOString() })); await f.send();
    vi.setSystemTime(Date.now() + 600000); const e = f.event('confirm:' + actionId); await f.handle(e);
    expect(e.update).toHaveBeenCalledWith({ buttons: [] }); expect(f.fetcher).toHaveBeenCalledOnce();
  });
  it('keeps validation feedback ephemeral and fails closed after an uncertain confirm', async () => {
    const f = await fixture(); await f.send();
    const cancel = f.event('cancel:' + actionId); f.response({ error: { code: 'invalid', message: 'Check the date.' } }, 400);
    await f.handle(cancel); expect(cancel.notice).toHaveBeenCalledWith('Check the date.');
    const confirm = f.event('confirm:' + actionId);
    f.fetcher.mockRejectedValue(new Error('PRIVATE CREDENTIAL'));
    await f.handle(confirm); await f.handle(f.event('confirm:' + actionId));
    expect(f.sent().slice(2)).toEqual(Array(2).fill({ op: 'confirm', ...source, requestId: confirm.id, actionId }));
    expect(confirm.update).toHaveBeenCalledWith({ buttons: [] });
    expect(confirm.notice).toHaveBeenCalledWith(expect.stringContaining('Check the website'));
    expect(f.logger.error).not.toHaveBeenCalled(); expect(f.logger.info).not.toHaveBeenCalled();
  });
  it('honors Retry-After for the actor and does not discard a valid card on a 403', async () => {
    const f = await fixture(); vi.useFakeTimers({ toFake: ['Date'] }); await f.send();
    const limited = f.event('confirm:' + actionId);
    f.fetcher.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '30' } }));
    await f.handle(limited);
    const blocked = f.event('confirm:' + actionId); await f.handle(blocked);
    expect(blocked.notice).toHaveBeenCalledWith(expect.stringContaining('30 seconds'));
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 31000);
    const forbidden = f.event('confirm:' + actionId); f.response({ error: { code: 'forbidden', message: 'sensitive' } }, 403);
    await f.handle(forbidden);
    expect(f.fetcher).toHaveBeenCalledTimes(3);
    expect(forbidden.notice).toHaveBeenCalledWith('You don’t have access to this event action.');
    expect(forbidden.update).not.toHaveBeenCalled();
  });
  it('aborts pending requests on disable and rejects old controls after reconfiguration', async () => {
    const f = await fixture(); await f.send();
    await f.bot.applySettings(settings, 4);
    const expired = f.event('confirm:' + actionId); await f.handle(expired);
    expect(expired.notice).toHaveBeenCalledWith(expect.stringContaining('fresh proposal'));
    f.state.desiredRevision = f.state.appliedRevision = 4;
    const aborted = vi.fn();
    f.fetcher.mockImplementationOnce((_, init) => new Promise((_, reject) => {
      init!.signal!.addEventListener('abort', () => { aborted(); reject(new Error('Sensitive transport context')); });
    }));
    await f.send({ id: '900000000000000001' });
    await f.bot.stop();
    expect(aborted).toHaveBeenCalledOnce(); expect(f.replyCard).toHaveBeenCalledOnce(); expect(f.reply).not.toHaveBeenCalled();
    expect(f.fetcher).toHaveBeenCalledTimes(2); expect(f.logger.error).not.toHaveBeenCalled();
  });
  it('does not activate a replacement that Discord failed to display', async () => {
    const f = await fixture(); await f.send();
    const edit = f.event('edit:' + actionId); await f.handle(edit);
    const submit = f.event(edit.showModal.mock.calls[0]![0].id, { kind: 'modal', value: 'Use 7 pm' });
    submit.update.mockRejectedValueOnce(new Error('Discord failure with private details'));
    f.response(preview({ actionId: nextId })); await f.handle(submit);
    expect(submit.update).toHaveBeenLastCalledWith({ buttons: [] });
    await f.handle(f.event('confirm:' + nextId)); await f.handle(f.event('confirm:' + actionId));
    expect(f.fetcher).toHaveBeenCalledTimes(2); expect(f.logger.error).not.toHaveBeenCalled();
  });
  it('reconciles a lost confirmation response with the same click and renders only the returned public receipt', async () => {
    const f = await fixture(); await f.send();
    const confirm = f.event('confirm:' + actionId);
    const receipt = { ...confirmed, url: 'https://fixture.invalid/events/' + nextId, text: 'Published at https://fixture.invalid/events/' + nextId };
    f.fetcher.mockRejectedValueOnce(new Error('connection lost after commit')); f.response(receipt);
    await f.handle(confirm);
    expect(f.sent().slice(1)).toEqual(Array(2).fill({ op: 'confirm', ...source, requestId: confirm.id, actionId }));
    expect(confirm.update).toHaveBeenCalledExactlyOnceWith({ content: receipt.text, buttons: [] });
  });
});
