import { HttpError } from '../../../packages/core/src/access.js';
import { discordId, type AssistantSettings } from '../definition.js';
import type { BotModuleContext, ModuleButton, ModuleComponentInteraction, ModuleMessage } from '../../../packages/module-sdk/src/server.js';
import { staffIntent } from './intent.js';
import { replyTarget, type CardReply } from './native-reply.js';
import { AssistantError, postCommand, type Command, type Review } from './transport.js';

const stale = 'This review is no longer current. Use the latest card or request a fresh proposal.';
const denied = 'Only the original writer with a current event writer role can use these controls.';
const unavailable = 'The staff event assistant is unavailable. Ask an owner to check the connection.';
const uncertain = 'I couldn’t verify the result. Check the website with staff before trying again.';
const lifetime = 10 * 60_000;

function staffHelp(writer: boolean) {
  const reads = [
    '**Public events · Detroit time**',
    '`What’s happening this weekend?` · `What events do we have next Wednesday?`',
    '`events this week` · `events next month` · `events 2027-03-01 to 2027-04-30` (up to 93 days)',
    '`find event: Smash` · `When is the next Smash?`',
    'Ask again for updates. Public results do not show private bookings.'
  ];
  if (!writer) return reads.join('\n');
  return [...reads, '', '**Propose a change · Event Managers**',
    '`Create biweekly events on Wednesdays starting this week for PC and PJs.`',
    '`Move Smash on March 5 to March 6 from 7 to 10 pm.`',
    'Use Discord Reply on my latest question or preview, or click Answer or Edit. Check the dates, hours and visibility. Only the Confirm button saves a change.',
    '', '**Optional shortcuts**',
    '`create dates: Smash | public | tabletop | 32 | 2027-03-05 18:00-21:00, 2027-04-16 17:00-20:00`',
    'For a regular group, replace the date list with `weekly 2027-03-05 through 2027-05-28 18:00-21:00` or use `biweekly` for every other week.',
    'To move a public event, replace ID with its GG event ID from a listing.',
    '`move occurrence ID 2027-04-16 to 2027-04-17 19:00-22:00`',
    'Repeat the original date to change just the hours. Use `move series` with the first ID and date to change every date. Dates sharing one event ID cannot move individually.',
    'If you start with a shortcut for a group or move, send the full revised command when editing.'
  ].join('\n');
}

function source(event: ModuleMessage | ModuleComponentInteraction) {
  return { guildId: event.guildId, channelId: event.channelId!, actorId: event.userId, requestId: event.id };
}

function buttons(review: Review): ModuleButton[] {
  const controls: ModuleButton[] = review.kind === 'clarification'
    ? [{ id: 'answer:' + review.actionId, label: 'Answer', style: 'primary' }]
    : [{ id: 'edit:' + review.actionId, label: 'Edit', style: 'primary' }];
  if (review.kind === 'preview' && review.canConfirm) controls.push({ id: 'confirm:' + review.actionId, label: 'Confirm', style: 'success' });
  controls.push({ id: 'cancel:' + review.actionId, label: 'Cancel', style: 'secondary' });
  return controls;
}

// A restart or settings change invalidates every outstanding card. Never persist draft/response text.
type Card = {
  actionId: string;
  actorId: string;
  expires: number;
  controls: ModuleButton[];
  replaceCommand: boolean;
  modal?: string;
  busy: boolean;
};
type Previous = { card: Card; target: CardReply };

function cardFor(review: Review, actorId: string, replaceCommand: boolean): Card {
  const expires = Math.min(Date.parse(review.expiresAt), Date.now() + lifetime);
  if (expires <= Date.now()) throw new AssistantError('stale');
  return { actionId: review.actionId, actorId, expires, controls: buttons(review), replaceCommand, busy: false };
}

export class StaffAssistant {
  private readonly cards = new Map<string, Card>();
  private readonly cooldowns = new Map<string, number>();
  private readonly controller = new AbortController();
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly context: BotModuleContext, private readonly config: AssistantSettings,
    private readonly channelSafe: () => Promise<boolean>, private readonly fetcher: typeof fetch = fetch) {}

  private inScope(event: ModuleMessage | ModuleComponentInteraction) {
    return !this.controller.signal.aborted && event.guildId === this.config.guildId && event.guildId === this.context.guildId
      && event.channelId === this.config.channelId && event.channelType === 0
      && discordId.safeParse(event.id).success && discordId.safeParse(event.userId).success;
  }

  private writer(event: ModuleMessage | ModuleComponentInteraction) {
    return this.config.writerRoleIds.some(role => role !== this.config.guildId && event.roleIds?.includes(role));
  }

  private async send(command: Command) {
    const retryAt = this.cooldowns.get(command.actorId) ?? 0;
    if (retryAt > Date.now()) throw new AssistantError('limited', undefined, retryAt);
    if (!await this.channelSafe()) throw new AssistantError('unavailable');
    try {
      return await postCommand(this.context.secrets, command, { fetcher: this.fetcher, signal: this.controller.signal });
    } catch (error) {
      if (error instanceof AssistantError && error.retryAt > Date.now()) this.cooldowns.set(command.actorId, error.retryAt);
      throw error;
    }
  }

  private feedback(error: unknown) {
    if (error instanceof AssistantError) {
      switch (error.kind) {
        case 'invalid': return error.feedback ?? 'Please check your request and use 1 to 2,000 characters.';
        case 'denied': return 'You don’t have access to this event action.';
        case 'stale': return stale;
        case 'limited': return `Please wait ${Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000))} seconds before trying again.`;
        case 'uncertain': return uncertain;
      }
    }
    return unavailable;
  }

  // Parsing can take 30 seconds. Release the shared worker queue while waiting and abort on disable.
  receive(message: ModuleMessage) {
    if (!this.inScope(message)) return;
    const target = replyTarget(message);
    if (target === null) return;
    let previous: Previous | undefined;
    if (target) {
      const card = this.cards.get(target.id);
      if (!card || !message.content.trim()) return;
      if (card.actorId !== message.userId || !this.writer(message)) return message.reply(denied);
      if (card.busy) return message.reply('I’m already processing this review.');
      previous = { card, target };
      if (card.expires <= Date.now()) {
        return this.retire(previous).then(() => {
          if (!this.controller.signal.aborted) return message.reply(stale);
        });
      }
      if (/^(?:please\s+|yes[, ]+)?(?:confirm|cancel|publish|approve|save|go ahead|do it|✅|❌)[.!?]*$/i.test(message.content.trim())) {
        return message.reply('Use the buttons on the latest card to confirm or cancel.');
      }
    }
    const request = previous
      ? { kind: 'draft' as const, text: message.content, replaceCommand: previous.card.replaceCommand }
      : staffIntent(message.content, message.mentionsBot);
    if (!request) return;
    for (const [id, card] of this.cards) if (card.expires <= Date.now() && !card.busy) this.cards.delete(id);
    for (const [id, until] of this.cooldowns) if (until <= Date.now()) this.cooldowns.delete(id);
    if (this.pending.size >= 8 || (!previous && this.cards.size >= 250)) return message.reply('The assistant is busy. Please try again shortly.');
    // Use the same synchronous lock as button clicks and modal submissions.
    if (previous) previous.card.busy = true;
    const task = this.start(message, request, previous).catch(() => {
      this.context.logger.error('Staff event reply failed.');
    }).finally(() => {
      if (previous) previous.card.busy = false;
      this.pending.delete(task);
    });
    this.pending.add(task);
  }

  private async retire({ card, target }: Previous) {
    if (this.cards.get(target.id) !== card) return;
    this.cards.delete(target.id);
    try { await target.clearButtons(); }
    catch { this.context.logger.error('Staff event controls could not be cleared.'); }
  }

  private async start(message: ModuleMessage, request: NonNullable<ReturnType<typeof staffIntent>>, previous?: Previous) {
    if (request.kind === 'draft') {
      if (!message.replyCard || !message.roleIds) return message.reply(unavailable);
      if (!this.writer(message)) return message.reply('You need an event writer role to create or move events. Try `events: help` for public schedule questions.');
    }
    try {
      // The durable claim covers Gateway replay, including after a worker restart. Store no content.
      await this.context.data.put('assistant-request:' + message.id, { received: true }, 0, lifetime);
      if (request.kind === 'help') {
        if (await this.channelSafe() && !this.controller.signal.aborted) await message.reply(staffHelp(this.writer(message)));
        return;
      }
      const result = await this.send({ op: 'message', ...source(message), text: request.text,
        ...(previous && { actionId: previous.card.actionId }) });
      if (this.controller.signal.aborted) return;
      if (previous) await this.retire(previous);
      if (this.controller.signal.aborted) return;
      if (request.kind === 'schedule' && result.kind === 'schedule') {
        for (const text of result.messages) {
          if (this.controller.signal.aborted) return;
          await message.reply(text);
        }
      } else if (request.kind === 'draft' && (result.kind === 'clarification' || result.kind === 'preview')) {
        const card = cardFor(result, message.userId, request.replaceCommand);
        const sent = await message.replyCard!({ content: result.text, buttons: card.controls });
        if (!this.controller.signal.aborted && discordId.safeParse(sent.id).success) this.cards.set(sent.id, card);
      } else await message.reply(unavailable);
    } catch (error) {
      if (this.controller.signal.aborted || (error instanceof HttpError && error.code === 'REVISION_CONFLICT')) return;
      if (previous && error instanceof AssistantError && ['stale', 'uncertain'].includes(error.kind)) {
        await this.retire(previous);
      }
      if (this.controller.signal.aborted) return;
      await message.reply(error instanceof AssistantError && error.kind === 'uncertain'
        ? 'I couldn’t get a complete response. Please try your question or proposal again.' : this.feedback(error));
    }
  }

  async interact(event: ModuleComponentInteraction) {
    if (!this.inScope(event) || !this.writer(event)) return event.notice(denied);
    const card = this.cards.get(event.messageId);
    if (!card) return event.notice(stale);
    if (card.actorId !== event.userId) return event.notice(denied);
    if (card.busy) return event.notice('I’m already processing this review.');
    if (card.expires <= Date.now()) {
      this.cards.delete(event.messageId);
      await event.update({ buttons: [] });
      return event.notice(stale);
    }
    const button = event.kind === 'button' && card.controls.some(control => control.id === event.customId);
    const edit = event.customId === 'edit:' + card.actionId;
    if (button && (edit || event.customId === 'answer:' + card.actionId)) {
      // This must be the first acknowledgement, before any storage or HTTP round trip.
      const id = `s:${card.actionId}:${event.id}`;
      await event.showModal({ id, title: edit ? 'Edit event draft' : 'Answer a question',
        label: card.replaceCommand ? 'Paste the full revised command' : edit ? 'What should change?' : 'Your answer', maxLength: 2000 });
      card.modal = id;
      return;
    }
    let command: Command;
    const actionId = card.actionId;
    if (event.kind === 'modal' && card.modal && event.customId === card.modal && typeof event.value === 'string') {
      card.modal = undefined;
      command = { op: 'message', ...source(event), text: event.value, actionId };
    } else if (button && event.customId === 'confirm:' + actionId) {
      command = { op: 'confirm', ...source(event), actionId };
    } else if (button && event.customId === 'cancel:' + actionId) {
      command = { op: 'cancel', ...source(event), actionId };
    } else return event.notice(stale);

    // Claim synchronously, before even the acknowledgement can yield to another click.
    card.busy = true;
    try {
      await event.deferUpdate();
      const result = await this.send(command);
      if (this.controller.signal.aborted) return;
      this.cards.delete(event.messageId);
      if (result.kind === 'schedule') throw new AssistantError('stale');
      const next = result.kind === 'preview' || result.kind === 'clarification' ? cardFor(result, event.userId, card.replaceCommand) : null;
      // Replace text and controls together. Never activate an unseen revision if Discord rejects the edit.
      await event.update({ content: result.text, buttons: next?.controls ?? [] });
      if (next && !this.controller.signal.aborted) this.cards.set(event.messageId, next);
    } catch (error) {
      if (this.controller.signal.aborted) return;
      const closed = !this.cards.has(event.messageId);
      if (closed || (error instanceof AssistantError && ['stale', 'uncertain'].includes(error.kind))) {
        this.cards.delete(event.messageId);
        await event.update({ buttons: [] }).catch(() => {});
      }
      await event.notice(closed && command.op === 'confirm' ? uncertain : this.feedback(error));
    } finally { card.busy = false; }
  }

  async stop() {
    this.controller.abort();
    this.cards.clear();
    this.cooldowns.clear();
    await Promise.allSettled(this.pending);
  }
}
