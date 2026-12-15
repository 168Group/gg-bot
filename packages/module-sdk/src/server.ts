import type { ModuleJob, ModuleResources } from './services.js';
export type { ModuleData, ModuleJobs, ModuleRecord, ModuleJob, ModuleResources } from './services.js';
import type { ZodType } from 'zod';
import type { Access, ModuleManifest, ModuleState } from './browser.js';

export interface Observation {
  guildId: string; sourceKey: string; type: string; subjectId: string;
  channelId: string | null; parentId: string | null; label: string;
  observedAt: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null;
}
export interface CommandDefinition {
  name: string; description: string; access: 'member' | 'viewer' | 'admin';
  options?: { name: string; description: string; type: 'string' | 'integer' | 'boolean' | 'channel'; required?: boolean }[];
}
export interface CommandContext {
  guildId: string; userId: string; channelId: string | null; access: Access | null;
  options: Record<string, string | number | boolean>;
}
export interface ModuleMessage extends CommandContext {
  id: string; content: string;
  /** Trusted runtime metadata: content explicitly mentions the connected bot. */
  mentionsBot?: boolean;
  /** Trusted runtime metadata: the author's role IDs from a forced membership fetch, excluding @everyone. */
  roleIds?: readonly string[];
  /** Discord channel type of the source channel (0 = guild text). */
  channelType?: number;
  reply(text: string): Promise<void>;
  /** Reply with exact content and module-namespaced buttons. Requires an onComponent registration. */
  replyCard?(card: ModuleCard): Promise<{ id: string }>;
}
export type ModuleButtonStyle = 'primary' | 'secondary' | 'success' | 'danger';
/** Local IDs are 1-60 characters of [A-Za-z0-9_:.-] and unique within a card. */
export interface ModuleButton { id: string; label: string; style: ModuleButtonStyle }
/** Content is sent exactly: 1-2000 characters, never truncated. Up to 25 buttons; [] clears controls. */
export interface ModuleCard { content: string; buttons: ModuleButton[] }
export interface ModuleCardUpdate { content?: string; buttons: ModuleButton[] }
/** One required paragraph field. Title and label 1-45 characters, maxLength 1-4000. */
export interface ModuleModal { id: string; title: string; label: string; maxLength: number }
export interface ModuleComponentInteraction {
  kind: 'button' | 'modal';
  /** Interaction snowflake. */
  id: string;
  /** Module-local ID. Validate it against your own state for messageId; modal values are untrusted text. */
  customId: string;
  userId: string; guildId: string; channelId: string; channelType: number;
  /** Roles from the interaction payload (current at interaction time), excluding @everyone. */
  roleIds: readonly string[];
  access: Access | null;
  /** Verified bot-authored source card. */
  messageId: string;
  value?: string;
  /** Buttons only, and only as the first response. */
  showModal(modal: ModuleModal): Promise<void>;
  deferUpdate(): Promise<void>;
  /** Edits the source card, before or after deferral. */
  update(card: ModuleCardUpdate): Promise<void>;
  /** Ephemeral notice to the actor, before or after deferral. */
  notice(text: string): Promise<void>;
}
export interface MessageSubscription { channelIds(): string[]; access: 'member' | 'admin' }
export interface ComponentSubscription { channelIds(): string[]; access: 'member' | 'admin' }
export interface BotMentionSubscription { access: 'member' | 'admin' }
export interface ModuleDefinition {
  manifest: ModuleManifest;
  settingsSchema: ZodType;
  defaultSettings: unknown;
  commands: string[];
  commandDefinitions?: CommandDefinition[];
  jobSchemas?: Record<string, ZodType>;
  settingsMigrations?: Record<number, (settings: unknown) => unknown>;
}
export interface Logger { info(message: string): void; error(message: string): void }
export interface BotModuleContext extends ModuleResources {
  guildId: string;
  settings: unknown;
  revision: number;
  logger: Logger;
  onObservation(handler: (observation: Observation) => Promise<void>): void;
  onCommand(name: string, handler: (context: CommandContext) => Promise<string>): void;
  onJob(type: string, handler: (job: ModuleJob) => Promise<string>): void;
  onMessage(subscription: MessageSubscription, handler: (message: ModuleMessage) => Promise<void>): void;
  onBotMention(subscription: BotMentionSubscription, handler: (message: ModuleMessage) => Promise<void>): void;
  /** Button and modal submissions on this module's bot cards in subscribed guild text channels. One per module. */
  onComponent(subscription: ComponentSubscription, handler: (interaction: ModuleComponentInteraction) => Promise<void>): void;
  /** Legacy environment-only lookup. Use secrets.get for dashboard-managed credentials. */
  secret(name: string): string;
  secrets: { get(name: string): Promise<string> };
  track(disposer: () => void | Promise<void>): void;
}
export interface BotModule extends ModuleDefinition {
  start(context: BotModuleContext): Promise<void>;
  applySettings(settings: unknown, revision: number): Promise<void>;
  stop(reason: string): Promise<void>;
}
export interface ModuleConfigurationStore {
  getModule(id: string): Promise<ModuleState>;
  secrets?(module: ModuleDefinition): { get(name: string): Promise<string> };
  resources?(moduleId: string): ModuleResources;
  acknowledge(id: string, state: ModuleState): Promise<void>;
  reject(id: string, revision: number, message: string): Promise<void>;
}
