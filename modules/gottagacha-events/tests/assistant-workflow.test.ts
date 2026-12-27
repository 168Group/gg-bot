import type { Message } from 'discord.js';
import { nativeReplyMetadata } from '../assistant/native-reply.js';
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
const ggId = '68956a23-783c-4e7f-bdd6-a794bc956b10';
const group = 'create dates: Smash | public | tabletop | 32 | 2027-03-05 18:00-21:00, 2027-03-20 17:00-20:00, 2027-04-16 18:00-21:00';
const moveOne = `move occurrence ${ggId} 2027-04-16 to 2027-04-17 19:00-22:00`;
const moveAll = `reschedule series ${ggId} 2027-03-05 to 2027-03-06 18:00-21:00`;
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
    expect(f.reply).toHaveBeenCalledWith(expect.stringContaining('Event Managers')); expect(f.get).not.toHaveBeenCalled();
    f.reply.mockClear();
    for (let i = 0; i < 2; i++) await f.send({ roleIds: [], content: 'Events today?' });
    expect(f.replyCard.mock.calls.map(([c]) => c)).toEqual(schedule.messages.map(content => ({ content, buttons: [] })));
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

const staffRequest = 'create bi weekly events on wednesday starting this week for pc and pjs';
const followupId = '444444444444444445', revisedCardId = '777777777777777778';
const botId = '999999999999999999';
function replyTo(id = messageId, change = {}, edit = vi.fn().mockResolvedValue(undefined)) {
  return nativeReplyMetadata({
    type: 19, guildId, channelId, reference: { type: 0, guildId, channelId, messageId: id },
    mentions: { repliedUser: { id: botId } }, channel: { messages: { edit } }, ...change
  } as unknown as Message, botId, () => true);
}

describe('conversations on staff cards', () => {
  it('routes conversational questions and proposals without rewriting the user’s wording', async () => {
    const f = await fixture();
    const reads = ['What’s happening this weekend?', 'What events do we have next Wednesday?', 'When’s the next Smash?', 'When is the next Smash',
      'Can you please list events for next month?', 'What is on the schedule for March 5?', 'What do we have on Friday?'];
    for (const [index, content] of reads.entries()) {
      expect(staffIntent(content), content).toMatchObject({ kind: 'schedule', text: content });
      f.response(schedule);
      await f.send({ id: '44444444444444445' + index, content, roleIds: [] });
    }
    expect(f.sent().map(c => c.text)).toEqual(reads);
    expect(f.replyCard.mock.calls.every(([c]) => !c.buttons.length)).toBe(true);
    for (const content of [staffRequest, 'Could you host a Smash tournament?', 'Can we set up PC and PJs every other week?',
      'Please add a Wednesday event', 'Plan a session', 'Schedule a private booking', 'Move Smash to tomorrow',
      'Move Smash on March 5 to March 6 from 7 to 10 pm', 'Can we reschedule Smash to next Wednesday?',
      'Move ' + ggId, 'Reschedule Smash', 'Move Smash', 'Move anime movie night to 12/31/2026 @ 7pm - 9pm',
      'Can you move that event to jan 14th from 8pm to 9:30pm', 'Move it to 12/31/2026 @ 7pm - 9pm',
      'Please reschedule this tournament', 'Could we move that to January 14th?', 'Create Smash on jan 14th']) {
      expect(staffIntent(content), content).toEqual({ kind: 'draft', text: content, replaceCommand: false });
      await f.send({ content, roleIds: [] });
    }
    expect(f.sent()).toHaveLength(reads.length);
    for (const text of ['Yes', 'No description', 'Wednesday at 7 pm', 'Let’s create an event', 'Can we add a ticket for Wednesday?',
      'Move the channel to Friday', 'When’s my shift?', 'What do we have to do next Wednesday?', 'Please set up a role for an event',
      'Could you set up the printer tomorrow?', 'Please move this to Wednesday', 'Reschedule my appointment',
      'Move that to the back room', 'Move it', 'Move this to tomorrow', 'Can you move that meeting to 3pm?',
      'Move me to jan 14th', 'Move that ticket to 12/31']) {
      expect(staffIntent(text), text).toBeNull();
    }
  });

  it('answers a move that points at “that event” with the website’s question, for its writer only', async () => {
    const f = await fixture(), content = 'Can you move that event to jan 14th from 8pm to 9:30pm';
    const text = 'Moving to Thursday, Jan 14, 2027 · 8 PM to 9:30 PM\nWhich event should I move? Reply with its exact title or GG event ID.';
    await f.send({ content, roleIds: [], id: '444444444444444445' });
    expect(f.reply).toHaveBeenCalledWith('Only Event Managers can create or move events. You can still ask me what’s on the public calendar.');
    expect(f.fetcher).not.toHaveBeenCalled();
    f.response(preview({ kind: 'clarification', canConfirm: false, text }));
    await f.send({ content });
    expect(f.sent()).toEqual([{ op: 'message', ...source, requestId: '444444444444444444', text: content }]);
    const [card] = f.replyCard.mock.calls[0]!;
    expect(card.content).toBe(text);
    expect(card.buttons.map(b => b.label)).toEqual(['Answer', 'Cancel']);
    const other = f.event('answer:' + actionId, { userId: writer });
    await f.handle(other);
    expect(other.notice).toHaveBeenCalledWith('Only the Event Manager who started this draft can change it.');
    expect(other.showModal).not.toHaveBeenCalled();
    const open = f.event('answer:' + actionId);
    await f.handle(open);
    f.response(preview({ actionId: nextId }));
    const answer = f.event(open.showModal.mock.calls[0]![0].id, { kind: 'modal', value: 'Anime Movie Night' });
    await f.handle(answer);
    expect(f.sent()[1]).toEqual({ op: 'message', ...source, requestId: answer.id, actionId, text: 'Anime Movie Night' });
    expect(answer.update).toHaveBeenCalledWith(expect.objectContaining({ content: preview().text }));
  });

  it('passes yes only as an answer, keeps a correctable card open and invalidates it on expiry', async () => {
    const f = await fixture(), edit = vi.fn().mockResolvedValue(undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    f.response(preview({ kind: 'clarification', canConfirm: false, text: 'Start next Wednesday?' }));
    await f.send({ content: staffRequest });
    await f.send({ content: 'yes', id: followupId });
    expect(f.fetcher).toHaveBeenCalledOnce();
    f.response({ error: { code: 'clarify', message: 'Give a date.' } }, 400);
    await f.send({ ...replyTo(messageId, {}, edit), content: 'yes', id: followupId });
    expect(f.sent()[1]).toEqual({ op: 'message', ...source, actionId, text: 'yes', requestId: followupId });
    expect(f.reply).toHaveBeenCalledWith('Give a date.');
    expect(edit).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 600000);
    await f.send({ ...replyTo(messageId, {}, edit), content: 'December 23', id: '444444444444444446' });
    expect(edit).toHaveBeenCalledOnce();
    expect(f.fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps the original writer, fresh Discord IDs and only the latest action through two direct replies', async () => {
    const f = await fixture(), edit = vi.fn().mockResolvedValue(undefined);
    const question = { kind: 'clarification', text: 'When should this end?', canConfirm: false };
    f.response(preview(question)); await f.send({ content: staffRequest });
    f.replyCard.mockResolvedValueOnce({ id: revisedCardId });
    f.response(preview({ ...question, actionId: nextId, text: 'What should the description say?' }));
    const answer = { ...replyTo(messageId, {}, edit), id: followupId, content: 'March 31, 6 to 9 pm.' };
    await f.send(answer); await f.send(answer);
    await f.send({ ...answer, id: '444444444444444446', content: original });
    expect(edit).toHaveBeenCalledExactlyOnceWith(messageId, { components: [], allowedMentions: { parse: [], repliedUser: false } });
    const third = '777777777777777779';
    f.replyCard.mockResolvedValueOnce({ id: third });
    f.response(preview({ actionId: ggId, text: 'PC and PJs\nBring pajamas! @here' }));
    await f.send({ ...replyTo(revisedCardId, {}, edit), id: '444444444444444447', content: 'Bring pajamas! @here' });
    expect(f.sent()).toEqual([
      { op: 'message', ...source, requestId: '444444444444444444', text: staffRequest },
      { op: 'message', ...source, requestId: followupId, text: answer.content, actionId },
      { op: 'message', ...source, requestId: '444444444444444447', text: 'Bring pajamas! @here', actionId: nextId }
    ]);
    expect(f.replyCard.mock.calls.map(([c]) => c.content)).toEqual([question.text, 'What should the description say?', 'PC and PJs\nBring pajamas! @here']);
    expect(edit).toHaveBeenCalledTimes(2);
    await f.handle(f.event('cancel:' + actionId));
    await f.handle(f.event('confirm:' + ggId, { messageId: revisedCardId }));
    expect(f.fetcher).toHaveBeenCalledTimes(3);
    const click = f.event('confirm:' + ggId, { messageId: third });
    f.response(confirmed); await f.handle(click);
    expect(f.sent()[3]).toEqual({ op: 'confirm', ...source, requestId: click.id, actionId: ggId });
    expect(JSON.stringify([...f.records.values()])).not.toContain('pajamas');
  });

  it('drops missing, deleted, forwarded, cross-channel, other-author and unowned references even for new commands', async () => {
    const f = await fixture(); await f.send();
    const ref = { guildId, channelId, messageId };
    for (const options of [{ type: 0 }, { reference: null }, { reference: { ...ref, type: 1 } },
      { reference: { ...ref, guildId: writer } }, { reference: { ...ref, channelId: writer } },
      { mentions: { repliedUser: null } }, { mentions: { repliedUser: { id: userId } } }]) {
      await f.send({ ...replyTo(messageId, options), id: followupId });
    }
    await f.send({ ...replyTo(revisedCardId), id: followupId });
    expect(f.reply).not.toHaveBeenCalled();
    for (const change of [{ roleIds: [] }, { userId: writer }, { content: 'Confirm!' }, { content: 'Cancel' }, { content: '✅' }]) {
      await f.send({ ...replyTo(), id: followupId, ...change });
    }
    expect(f.fetcher).toHaveBeenCalledOnce();
    expect(f.reply).toHaveBeenCalledTimes(5);
  });

  it('locks edits against concurrent replies and clicks, failing closed even if Discord cannot clear the card', async () => {
    const f = await fixture(); await f.send();
    let deliver!: (result: Response) => void;
    f.fetcher.mockReturnValueOnce(new Promise<Response>(resolve => { deliver = resolve; }));
    const edit = vi.fn().mockRejectedValue(new Error('sensitive'));
    const answer = { ...replyTo(messageId, {}, edit), id: followupId, content: 'Change that to 7 pm' };
    await f.send(answer);
    await f.handle(f.event('confirm:' + actionId));
    await f.send({ ...answer, id: '444444444444444446' });
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    deliver(Response.json({ error: { code: 'gone', message: 'private' } }, { status: 410 }));
    await setImmediate();
    expect(edit).toHaveBeenCalledOnce();
    await f.handle(f.event('confirm:' + actionId));
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(f.logger.error).toHaveBeenCalledExactlyOnceWith('Staff event controls could not be cleared.');
  });
});

describe('conversational public calendar reads', () => {
  it('forwards the four reported questions unchanged as reads and shows only the supplied Discord markdown', async () => {
    const questions = ["When's the next Smash tournament?", 'When is the next friday night magic',
      'When is the next gundam card gam', 'Do we not have an event for gundam tcg every week on monday'];
    // Synthetic responses. Only the website decides whether dates or likely title matches exist.
    const answers = ['I couldn’t find **Smash** on the public calendar.',
      '**Friday Night Magic** is tomorrow, **Friday, Dec 18**.\n9 PM to 2 AM Saturday · Detroit time',
      '**Gundam Card Game**\nMonday, Dec 21 · 6 PM',
      '**Gundam Card Game**\nI found two Mondays on the calendar.\n- Dec 21 · 6 PM\n- Jan 4 · 6 PM'];
    const f = await fixture();
    for (const [i, content] of questions.entries()) {
      f.response({ ...schedule, messages: [answers[i]] });
      await f.send({ content, roleIds: [], id: '44444444444444445' + i });
    }
    expect(f.sent()).toEqual(questions.map((text, i) => ({ ...source, op: 'message', requestId: '44444444444444445' + i, text })));
    expect(f.replyCard.mock.calls.map(([c]) => c)).toEqual(answers.map(content => ({ content, buttons: [] })));
    expect(f.reply).not.toHaveBeenCalled();
    expect(f.logger.error).not.toHaveBeenCalled();
  });

  it('recognises questions about times, named events, weekday patterns and upcoming dates', () => {
    for (const text of ['What time is FNM?', 'What time does Friday Night Magic start?', 'When is Smash',
      'Do we play Gundam every Monday?', 'Don’t we run Gundam on Mondays?', "Don't we have a Gundam tournament this week?",
      'Do we have an event for Pokémon TCG this weekend?', 'Is there a Smash tournament this week?',
      'Any Gundam events coming up?', 'Which days do we play Gundam?', 'How often do we have Magic?',
      'Are there any Smash tournaments this weekend?', 'When do we run Lorcana?', 'Are we running PC and PJs this week?',
      'What’s on tonight?', 'Anything going on tonight?', 'Please list events for tonight', 'Any events next month?',
      'What day is FNM?', 'When are Pokémon tournaments?', 'How often is Gundam TCG?', 'what time does FNM begin']) {
      expect(staffIntent(text), text).toMatchObject({ kind: 'schedule', text });
    }
    for (const text of ['Are we running out of pens?', 'Do we have coffee?', 'Any idea how to get there?', 'Do we have any shifts Monday?',
      'What time is it?', 'How often do we have to do that?', 'Is there a ticket for Gundam?', 'What day is my appointment?',
      'Do we have a game? Delete it', 'When’s Smash?\nMove it to Friday', 'Are we running <#123> tonight?', 'When is @everyone free?',
      'What time does https://example.test start?', 'What about Monday?', 'Is it every week?', 'What time?', 'What time is the staff meeting?']) {
      expect(staffIntent(text), text).toBeNull();
    }
  });

  it('binds a short follow-up to the public topic, never a suggested title or a draft action', async () => {
    const f = await fixture();
    const first = 'Do we not have an event for gundam tcg every week on monday';
    f.response({ ...schedule, messages: ['Try **another title**. @here ' + ggId] });
    await f.send({ content: first, roleIds: [] });
    const followup = { ...replyTo(), id: followupId, content: 'What about Tuesdays?', roleIds: [] };
    await f.send({ id: followupId, content: followup.content });
    await f.send({ ...followup, userId: writer });
    await f.send({ ...followup, channelId: writer });
    await f.send({ ...followup, ...replyTo(revisedCardId) });
    await f.send({ ...followup, ...replyTo(messageId, { mentions: { repliedUser: null } }) });
    for (const content of ['Confirm', 'Cancel', 'Create an event for Smash', 'Move Smash to tomorrow', 'Hello', 'What about Monday? @here']) {
      await f.send({ ...followup, roleIds: [writer], content });
    }
    expect(f.fetcher).toHaveBeenCalledOnce();
    f.replyCard.mockResolvedValueOnce({ id: revisedCardId });
    f.response({ ...schedule, messages: ['**Public dates**'] });
    await f.send(followup); await f.send(followup);
    f.response({ ...schedule, messages: ['**Upcoming schedule**'] });
    await f.send({ ...replyTo(revisedCardId), id: '444444444444444446', content: 'Is that every week?', roleIds: [] });
    expect(f.sent()).toEqual([
      { op: 'message', ...source, requestId: '444444444444444444', text: first },
      { op: 'message', ...source, requestId: followupId, text: 'Do we have gundam tcg on Tuesdays?' },
      { op: 'message', ...source, requestId: '444444444444444446', text: 'How often do we have gundam tcg?' }
    ]);
    expect(f.replyCard.mock.calls.every(([c]) => c.buttons.length === 0)).toBe(true);
    expect(JSON.stringify([...f.records.values()])).not.toContain('gundam');
    expect(f.logger.error).not.toHaveBeenCalled();
  });

  it('never guesses a title from a general listing and keeps a complete new question intact', async () => {
    const f = await fixture();
    f.response({ ...schedule, messages: ['**Friday Night Magic**', '**Smash**'] });
    f.replyCard.mockResolvedValueOnce({ id: messageId }).mockResolvedValueOnce({ id: revisedCardId });
    await f.send({ content: 'Anything going on tonight?', roleIds: [] });
    await f.send({ ...replyTo(), content: 'What time is it?', id: followupId });
    expect(f.reply).toHaveBeenCalledWith(expect.stringContaining('Which event'));
    expect(f.fetcher).toHaveBeenCalledOnce();
    f.response(schedule);
    await f.send({ ...replyTo(revisedCardId), content: 'What about next Wednesday?', id: '444444444444444446' });
    f.response(schedule);
    await f.send({ ...replyTo(revisedCardId), content: 'What time does FNM start?', id: '444444444444444447' });
    expect(f.sent().map(c => c.text)).toEqual(['Anything going on tonight?', 'Events next Wednesday', 'What time does FNM start?']);
  });

  it('uses the reader’s corrected title on the next turn and never treats a correction as permission to write', async () => {
    const f = await fixture();
    f.response({ ...schedule, messages: ['Does it go by another name?'] });
    await f.send({ content: 'When is the next GCG?' });
    await f.send({ content: 'I meant Gundam TCG', id: followupId });
    for (const content of ['I meant confirm', 'I meant create a private event', 'I meant our staff meeting', 'I meant <@123>']) {
      await f.send({ ...replyTo(), id: followupId, content });
    }
    expect(f.fetcher).toHaveBeenCalledOnce();
    f.replyCard.mockResolvedValueOnce({ id: revisedCardId });
    f.response({ ...schedule, messages: ['**Gundam TCG** is on **Monday, Dec 21**.\n7 PM to midnight · Detroit time'] });
    await f.send({ ...replyTo(), content: 'I meant Gundam TCG', id: followupId });
    f.response(schedule);
    await f.send({ ...replyTo(revisedCardId), content: 'What time?', id: '444444444444444446' });
    expect(f.sent().slice(1)).toEqual([
      { op: 'message', ...source, requestId: followupId, text: 'When is the next Gundam TCG?' },
      { op: 'message', ...source, requestId: '444444444444444446', text: 'What time is Gundam TCG?' }
    ]);
  });

  it('asks for a name instead of recycling an ID or an ambiguous topic', async () => {
    for (const content of ['When is the next Smash or Gundam tournament?', 'find event: ' + ggId]) {
      const f = await fixture();
      f.response({ ...schedule, messages: ['**Multiple choices**'] });
      await f.send({ content });
      await f.send({ ...replyTo(), id: followupId, content: 'Is that every week?' });
      expect(f.reply).toHaveBeenCalledWith(expect.stringContaining('Which event'));
      expect(f.fetcher).toHaveBeenCalledOnce();
    }
  });

  it('expires reply context, clears it on reconfiguration, and does not store search topics in claims', async () => {
    const f = await fixture();
    vi.useFakeTimers({ toFake: ['Date'] });
    f.response(schedule);
    await f.send({ content: 'When is the next Smash?' });
    vi.setSystemTime(Date.now() + 600000);
    await f.send({ ...replyTo(), id: followupId, content: 'What time?' });
    expect(f.fetcher).toHaveBeenCalledOnce();
    f.response(schedule);
    await f.send({ id: followupId, content: 'What time is FNM?' });
    await f.bot.applySettings(settings, 4);
    f.state.desiredRevision = f.state.appliedRevision = 4;
    await f.send({ ...replyTo(), content: 'What about Monday?', id: '444444444444444446' });
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect([...f.records.values()]).toEqual([{ received: true }, { received: true }]);
  });

  it('still supports a plain schedule reader without the SDK card helper', async () => {
    const f = await fixture();
    f.response(schedule);
    await f.send({ roleIds: [], content: 'What’s happening tonight?', replyCard: undefined });
    expect(f.reply.mock.calls.flat()).toEqual(schedule.messages);
    expect(f.replyCard).not.toHaveBeenCalled();
  });
});

describe('staff schedule questions and date changes', () => {
  it('limits new searches and moves to deliberate commands, preserving title spelling and scope', () => {
    for (const text of ['events this week', 'EVENTS NEXT WEEK?', 'Events this month', 'events next month',
      'events 2027-03-01 to 2027-04-30', 'events 2027-03-01 through 2027-04-30', 'find event: Pokémon TCG',
      'when is Smash?', 'When is the next Smash?']) {
      expect(staffIntent(text)).toMatchObject({ kind: 'schedule', text });
    }
    for (const text of [group, moveOne, moveAll, moveOne.replace('move', 'Reschedule'), moveAll.replace('reschedule', 'MOVE'),
      moveOne.replace('04-17', '04-16'), group.replace('public', 'private').replace('32', 'unlimited')]) {
      expect(staffIntent('event: ' + text)).toMatchObject({ kind: 'draft', text, replaceCommand: true });
    }
    for (const text of ['I remember events next month', 'events this week and tickets', 'when is our shift?',
      'when is <@123> free?', 'when is Smash? Can someone check?', 'find event: ', 'find event: ' + 'a'.repeat(101),
      'find event: Smash\n' + moveOne, 'move series tickets into another channel',
      'accept: ' + group, 'note: ' + moveAll, 'When is Smash?\nConfirm', 'help', 'WhoComing tournament: ' + moveOne]) {
      expect(staffIntent(text), text).toBeNull();
    }
  });

  it('keeps help local, scoped to the channel and role, and deduplicated', async () => {
    const f = await fixture(), content = 'events: help';
    await f.send({ content, channelType: 11 });
    for (let i = 0; i < 2; i++) await f.send({ content, roleIds: [] });
    expect(f.reply).toHaveBeenCalledOnce();
    const [reader] = f.reply.mock.calls[0]!;
    expect(reader).toContain('What’s happening tonight?'); expect(reader).not.toContain('Confirm');
    await f.send({ content, id: '444444444444444445' });
    const [manager] = f.reply.mock.calls[1]!;
    expect(manager).toContain('**Confirm**'); expect(manager).toContain('**Reply**');
    expect(manager).not.toContain('create dates:'); expect(manager.length).toBeLessThan(640);
    await f.send({ content: 'events: shortcuts', id: '444444444444444446' });
    const [commands] = f.reply.mock.calls[2]!;
    expect(commands).toContain('create dates:'); expect(commands).toContain('move occurrence');
    expect(commands).toContain('weekly'); expect(commands).toContain('biweekly');
    expect(commands).toContain('move series'); expect(commands.length).toBeLessThanOrEqual(1900);
    await f.send({ content: 'events: shortcuts', id: '444444444444444447', roleIds: [] });
    expect(f.reply.mock.calls[3]![0]).toContain('find event:');
    expect(f.reply.mock.calls[3]![0]).not.toContain('move series');
    f.state.desiredRevision++;
    await f.send({ content, id: '444444444444444448' });
    expect(f.reply).toHaveBeenCalledTimes(4);
    expect(f.replyCard).not.toHaveBeenCalled(); expect(f.get).not.toHaveBeenCalled(); expect(f.fetcher).not.toHaveBeenCalled();
  });

  it.each(['weekly', 'biweekly'])('submits one %s group and displays every website-supplied date across months', async cadence => {
    const f = await fixture();
    const content = `create dates: Smash | public | tabletop | 32 | ${cadence} 2027-03-05 through 2027-05-28 18:00-21:00`;
    const dates = ['03-05', '03-12', '03-19', '03-26', '04-02', '04-09', '04-16', '04-23', '04-30', '05-07', '05-14', '05-21', '05-28'];
    const lines = dates.filter((_, i) => cadence === 'weekly' || i % 2 === 0).map(day => `2027-${day} 18:00–21:00`);
    const text = ['Public group · Detroit', ...lines].join('\n');
    f.response(preview({ text }));
    await f.send({ content });
    expect(f.sent()).toEqual([{ ...source, op: 'message', requestId: '444444444444444444', text: content }]);
    expect(f.replyCard).toHaveBeenCalledOnce();
    expect(f.replyCard.mock.calls[0]![0].content).toBe(text);
    const click = f.event('confirm:' + actionId);
    f.response({ error: { code: 'stale_action', message: 'A date is no longer available.' } }, 409);
    await f.handle(click); await f.handle(f.event('confirm:' + actionId));
    expect(click.update).toHaveBeenCalledWith({ buttons: [] });
    expect(f.sent().slice(1)).toEqual([{ ...source, op: 'confirm', requestId: click.id, actionId }]);
  });

  it('keeps search read-only and re-reads a changed schedule on a new question', async () => {
    const f = await fixture();
    const question = 'When is the next Smash?';
    const before = ['**Smash** is on **Friday, Apr 16**.\n6 PM to 9 PM · Detroit time'];
    const after = ['**Smash** is on **Saturday, Apr 17**.\n7 PM to 10 PM · Detroit time'];
    f.response({ ...schedule, messages: before }); f.response({ ...schedule, messages: after });
    for (const id of ['444444444444444444', '444444444444444445']) {
      await f.send({ content: question, id, roleIds: [] });
    }
    expect(f.replyCard.mock.calls.map(([c]) => c)).toEqual([...before, ...after].map(content => ({ content, buttons: [] })));
    expect(f.sent().map(c => c.text)).toEqual([question, question]);
    await f.send({ content: 'find event: Smash', id: '444444444444444446' }); // unexpected preview
    expect(f.replyCard).toHaveBeenCalledTimes(2);
    expect(JSON.stringify([...f.records.values()])).not.toContain('Smash');
  });

  it.each([group, moveOne, moveAll])('requires a current writer for %s and submits only an actor-bound proposal', async content => {
    const f = await fixture();
    await f.send({ content, roleIds: [], access: 'owner' });
    await f.send({ content, channelType: 11 }); await f.send({ content, channelId: writer });
    expect(f.fetcher).not.toHaveBeenCalled(); expect(f.get).not.toHaveBeenCalled();
    const text = 'Fixture conflict or protected roster.\n2027-04-16 cannot be moved.';
    f.response(preview({ canConfirm: false, text })); await f.send({ content });
    const card = f.replyCard.mock.calls[0]![0];
    expect(card.content).toBe(text); expect(card.buttons.map(b => b.label)).toEqual(['Edit', 'Cancel']);
    await f.handle(f.event('confirm:' + actionId));
    await f.handle(f.event('edit:' + actionId, { roleIds: [] }));
    expect(f.sent()).toEqual([{ ...source, op: 'message', requestId: '444444444444444444', text: content }]);
  });

  it('keeps one group together through replacement, stale clicks, role loss and duplicate confirmation', async () => {
    const f = await fixture(), revised = group.replace('04-16 18:00-21:00', '04-17 19:00-22:00');
    f.response({ ...preview(), kind: 'clarification', canConfirm: false, text: 'Check the third date.' });
    await f.send({ content: group });
    const answer = f.event('answer:' + actionId);
    await f.handle(answer);
    const modal = answer.showModal.mock.calls[0]![0];
    expect(modal.label).toContain('full revised command');
    const text = 'Fixture dates · Detroit\n2027-03-05 18:00-21:00\n2027-03-20 17:00-20:00\n2027-04-17 19:00-22:00';
    f.response(preview({ actionId: nextId, text }));
    const submit = f.event(modal.id, { kind: 'modal', value: revised });
    await f.handle(submit);
    expect(submit.update.mock.calls[0]![0].content).toEqual(text);
    const edit = f.event('edit:' + nextId);
    await f.handle(edit);
    expect(edit.showModal.mock.calls[0]![0].label).toBe(modal.label);
    await f.handle(f.event('confirm:' + actionId));
    await f.handle(f.event('confirm:' + nextId, { roleIds: [] }));
    const click = f.event('confirm:' + nextId);
    const receipt = 'Created three fixture dates.\nFirst, second and third receipts as supplied by GG.';
    f.response({ ...confirmed, eventId: ggId, url: 'https://fixture.invalid/events/' + ggId, text: receipt });
    await Promise.all([f.handle(click), f.handle(f.event('confirm:' + nextId))]);
    expect(click.update).toHaveBeenCalledWith({ content: receipt, buttons: [] });
    expect(f.sent()).toEqual([
      { ...source, op: 'message', requestId: '444444444444444444', text: group },
      { ...source, op: 'message', requestId: submit.id, text: revised, actionId },
      { ...source, op: 'confirm', requestId: click.id, actionId: nextId }
    ]);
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
