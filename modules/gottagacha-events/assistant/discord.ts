import type { BotModuleContext, ModuleMessage } from '../../../packages/module-sdk/src/server.js';

// Temporary structural view of the agreed additive OMOBot interface. No raw Discord client access.
// The host filters webhooks/bots, verifies membership and source, namespaces IDs and suppresses all
// mentions (including repliedUser) on replies, card edits and ephemeral follow-ups.
export interface Button {
  id: string;
  label: string;
  style: 'primary' | 'secondary' | 'success' | 'danger';
}
export type StaffMessage = ModuleMessage & {
  roleIds?: readonly string[];
  channelType?: number;
  replyCard?(card: { content: string; buttons: Button[] }): Promise<{ id: string }>;
};
export interface Component {
  kind: 'button' | 'modal';
  id: string;
  customId: string;
  guildId: string;
  channelId: string;
  channelType: number;
  userId: string;
  roleIds: readonly string[];
  access: ModuleMessage['access'];
  messageId: string;
  value?: string;
  showModal(input: { id: string; title: string; label: string; maxLength: number }): Promise<void>;
  deferUpdate(): Promise<void>;
  update(card: { content?: string; buttons: Button[] }): Promise<void>;
  notice(text: string): Promise<void>;
}
export type StaffRuntime = Omit<BotModuleContext, 'onComponent'> & {
  onComponent?(subscription: { channelIds(): string[]; access: 'member' }, handler: (event: Component) => Promise<void>): void;
};
