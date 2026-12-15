import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle,
  type ButtonInteraction, type Interaction, type ModalMessageModalSubmitInteraction } from 'discord.js';
import { accessFor } from '../../../packages/core/src/access.js';
import type { Config } from '../../../packages/core/src/config.js';
import type { ModuleHost } from '../../../packages/core/src/host.js';
import type { ModuleButton, ModuleCard, ModuleCardUpdate, ModuleComponentInteraction, ModuleModal } from '../../../packages/module-sdk/src/server.js';

/** Wire format: omo:<moduleId>:<localId>. Module IDs are at most 32 characters, so 60 local characters fit Discord's 100. */
const prefix = 'omo:';
const localId = /^[A-Za-z0-9_:.-]{1,60}$/;
const moduleId = /^[a-z][a-z0-9-]{0,31}$/;
const styles = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger } as const;
/** Discord's text input field ID for the single paragraph answer. */
const valueField = 'value';
export const noMentions = { parse: [] as never[], repliedUser: false };
export const unavailableText = 'This action is no longer available.';
export const deniedText = 'Your account does not have access to this action.';

export function encodeCustomId(module: string, local: string): string {
  if (!moduleId.test(module) || typeof local !== 'string' || !localId.test(local)) throw new Error('Invalid component ID.');
  return `${prefix}${module}:${local}`;
}
export function decodeCustomId(customId: string): { moduleId: string; localId: string } | null {
  if (!customId.startsWith(prefix)) return null;
  const rest = customId.slice(prefix.length), split = rest.indexOf(':');
  if (split < 0) return null;
  const module = rest.slice(0, split), local = rest.slice(split + 1);
  return moduleId.test(module) && localId.test(local) ? { moduleId: module, localId: local } : null;
}
function checkContent(content: unknown): string {
  if (typeof content !== 'string' || content.length < 1 || content.length > 2000) throw new Error('Card content must be 1-2000 characters.');
  return content;
}
export function buildRows(module: string, buttons: ModuleButton[]): ActionRowBuilder<ButtonBuilder>[] {
  if (!Array.isArray(buttons) || buttons.length > 25) throw new Error('Cards support up to 25 buttons.');
  const seen = new Set<string>(), rows: ActionRowBuilder<ButtonBuilder>[] = [];
  buttons.forEach((button, index) => {
    if (typeof button.label !== 'string' || button.label.length < 1 || button.label.length > 80) throw new Error('Button labels must be 1-80 characters.');
    if (!Object.hasOwn(styles, button.style)) throw new Error('Unknown button style.');
    if (seen.has(button.id)) throw new Error('Button IDs must be unique within a card.');
    seen.add(button.id);
    if (index % 5 === 0) rows.push(new ActionRowBuilder<ButtonBuilder>());
    rows.at(-1)!.addComponents(new ButtonBuilder().setCustomId(encodeCustomId(module, button.id)).setLabel(button.label).setStyle(styles[button.style]));
  });
  return rows;
}
export function cardPayload(module: string, card: ModuleCard) {
  return { content: checkContent(card.content), components: buildRows(module, card.buttons), allowedMentions: noMentions };
}
function updatePayload(module: string, card: ModuleCardUpdate) {
  return { ...(card.content === undefined ? {} : { content: checkContent(card.content) }), components: buildRows(module, card.buttons), allowedMentions: noMentions };
}
function modalPayload(module: string, modal: ModuleModal): ModalBuilder {
  const text = (value: unknown, max: number) => typeof value === 'string' && value.length >= 1 && value.length <= max;
  if (!text(modal.title, 45) || !text(modal.label, 45)) throw new Error('Modal title and label must be 1-45 characters.');
  if (!Number.isInteger(modal.maxLength) || modal.maxLength < 1 || modal.maxLength > 4000) throw new Error('Modal maxLength must be 1-4000.');
  return new ModalBuilder().setCustomId(encodeCustomId(module, modal.id)).setTitle(modal.title).addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId(valueField).setLabel(modal.label)
      .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(modal.maxLength)));
}

interface ComponentRouting {
  config: Config;
  host: ModuleHost;
  botId: string | undefined;
  available(): boolean;
  /** Auto-acknowledge deadline. Discord allows 3 s; the default leaves margin for the request itself. */
  ackDeadlineMs?: number;
}

/**
 * Route a button or modal submission on a module card. Returns false for interactions this router does not own.
 * Routing is synchronous apart from Discord responses: no membership fetch, storage or host-queue work precedes the
 * acknowledgement, and roles come from the interaction payload, which Discord sends current at interaction time.
 */
export async function dispatchModuleComponent(interaction: Interaction, routing: ComponentRouting): Promise<boolean> {
  if (!interaction.isButton() && !interaction.isModalSubmit()) return false;
  const route = decodeCustomId(interaction.customId);
  if (!route) return false;
  const { config, host, botId, available } = routing;
  // DMs, other guilds and anything without a bot-authored source card are dropped without a response.
  const source = interaction.isButton() ? interaction.message : interaction.isFromMessage() ? interaction.message : null;
  if (!interaction.inGuild() || interaction.guildId !== config.DISCORD_GUILD_ID || interaction.user.bot || !source || !botId
    || source.author.id !== botId || source.webhookId || source.channelId !== interaction.channelId || !interaction.channelId) return true;
  const reject = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: noMentions }).then(() => {}, () => {});
  const channelType = interaction.channel?.type;
  if (!available() || channelType !== ChannelType.GuildText) { await reject(unavailableText); return true; }
  const member = interaction.member;
  const roles = Array.isArray(member.roles) ? member.roles : [...member.roles.cache.keys()];
  const roleIds = Object.freeze(roles.filter(role => role !== config.DISCORD_GUILD_ID));
  const kind = interaction.isButton() ? 'button' : 'modal';
  const value = interaction.isModalSubmit() ? interaction.fields.getTextInputValue(valueField) : undefined;

  // All responses go through one chain so the auto-acknowledgement can never race a module response.
  let state: 'none' | 'modal' | 'deferred' | 'updated' | 'replied' = 'none';
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(operation: () => Promise<T>): Promise<T> => { const next = chain.then(operation); chain = next.catch(() => {}); return next; };
  const acknowledged = () => state !== 'none';
  const target = interaction as ButtonInteraction | ModalMessageModalSubmitInteraction;
  const deferUpdate = () => serial(async () => {
    if (state === 'modal') throw new Error('The interaction was answered with a modal.');
    if (acknowledged()) return;
    await target.deferUpdate(); state = 'deferred';
  });
  const event: ModuleComponentInteraction = {
    kind, id: interaction.id, customId: route.localId, userId: interaction.user.id, guildId: interaction.guildId,
    channelId: interaction.channelId, channelType, roleIds, messageId: source.id,
    access: accessFor(config, interaction.user.id, [...roleIds], true), ...(value === undefined ? {} : { value }),
    showModal: modal => serial(async () => {
      if (!interaction.isButton()) throw new Error('Modals can only be opened from buttons.');
      if (acknowledged()) throw new Error('Modals must be the first response.');
      const payload = modalPayload(route.moduleId, modal);
      if (!available()) throw new Error('The bot is unavailable.');
      await interaction.showModal(payload); state = 'modal';
    }),
    deferUpdate,
    update: card => serial(async () => {
      if (state === 'modal') throw new Error('The interaction was answered with a modal.');
      const payload = updatePayload(route.moduleId, card);
      if (state === 'none') { await target.update(payload); state = 'updated'; }
      // After an ephemeral notice the interaction reply is that notice, so the bot edits its own card directly.
      else if (state === 'replied') await source.edit(payload);
      else await target.editReply(payload);
    }),
    notice: text => serial(async () => {
      if (state === 'modal') throw new Error('The interaction was answered with a modal.');
      const payload = { content: checkContent(text), flags: MessageFlags.Ephemeral as const, allowedMentions: noMentions };
      if (state === 'none') { await target.reply(payload); state = 'replied'; }
      else await target.followUp(payload);
    })
  };
  const result = host.component(route.moduleId, event);
  if (result.status !== 'accepted') { await reject(result.status === 'denied' ? deniedText : unavailableText); return true; }
  const timer = setTimeout(() => { void deferUpdate().catch(() => {}); }, routing.ackDeadlineMs ?? 2500);
  try { await result.done; } finally { clearTimeout(timer); }
  // A handler that returned without responding still acknowledges, so the client never shows a failure.
  await deferUpdate().catch(() => {});
  return true;
}
