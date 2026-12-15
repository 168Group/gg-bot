import { z } from 'zod';
import type { ModuleDefinition } from '../../packages/module-sdk/src/server.js';

export const discordId = z.string().regex(/^[1-9]\d{16,19}$/);
const assistantSchema = z.strictObject({
  guildId: discordId, channelId: discordId, writerRoleIds: z.array(discordId).min(1).max(100)
}).refine(({ writerRoleIds, guildId }) => !writerRoleIds.includes(guildId) && new Set(writerRoleIds).size === writerRoleIds.length,
  'Choose distinct writer roles and leave out @everyone.');
export type AssistantSettings = z.infer<typeof assistantSchema>;

const previousSettings = z.object({
  mode: z.enum(['disconnected', 'fixtures', 'api-readonly']),
  staffChannelIds: z.array(z.string().regex(/^\d{17,20}$/)).max(10).refine(ids => new Set(ids).size === ids.length, 'Choose each channel once.')
}).strict();
export const settingsSchema = previousSettings.extend({ assistant: assistantSchema.optional() })
  .refine(settings => !settings.assistant || settings.mode !== 'fixtures', 'Turn off the staff assistant before using fixtures.');
export type EventSettings = z.infer<typeof settingsSchema>;
export const definition = {
  manifest: {
    id: 'gottagacha-events', name: 'GottaGacha events', version: '0.6.0', apiVersion: 1 as const,
    description: 'Browse public events, explore sample data or connect a dedicated staff event channel.',
    dependencies: [], requiredIntents: ['GuildMessages', 'MessageContent'],
    requiredBotPermissions: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'], requiredSecrets: [
      'GG_API_KEY', 'GG_ASSISTANT_ORIGIN', 'GG_ASSISTANT_API_KEY', 'GG_EVENTS_SIGNING_SECRET'
    ], settingsVersion: 3
  },
  settingsSchema, defaultSettings: { mode: 'disconnected', staffChannelIds: [] } satisfies EventSettings,
  commands: ['events upcoming', 'events draft'],
  commandDefinitions: [
    { name: 'events upcoming', description: 'Browse the upcoming week or sample events', access: 'member' },
    { name: 'events draft', description: 'Review a saved event draft without publishing', access: 'admin', options: [{ name: 'id', description: 'Draft review ID', type: 'string', required: true }] }
  ],
  settingsMigrations: { 1: (input: unknown) => previousSettings.parse(input), 2: (input: unknown) => previousSettings.parse(input) },
  jobSchemas: {
    'refresh-fixtures': z.object({ revision: z.number().int().positive() }).strict(),
    'refresh-api': z.object({ revision: z.number().int().positive() }).strict()
  }
} satisfies ModuleDefinition;
