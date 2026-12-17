import type { BotModule, BotModuleContext } from '../../packages/module-sdk/src/server.js';
import type { ModulePackageServices } from '../../packages/core/src/module-package.js';
import { canMutate } from '../../packages/core/src/access.js';
import { staffIntent } from './assistant/intent.js';
import { replyTarget } from './assistant/native-reply.js';
import { staffChannelExcluded } from './assistant/privacy.js';
import { StaffAssistant } from './assistant/workflow.js';
import { API_KEY_PATTERN, EventReadError, fetchEvents } from './client.js';
import { refreshLive, type EventReader } from './live-service.js';
import { liveView, type LiveSnapshot } from './live-model.js';
import { definition, settingsSchema } from './definition.js';
import { type FixtureSnapshot } from './fixtures.js';
import { refreshFixtures } from './service.js';
import { renderDraft, saveDraft, type Draft } from './drafts.js';
import { scheduleHourlyRefresh } from './schedule.js';
import { formatLiveEvents, formatFixtureEvents, asksForEvents, EventReplyGate } from './replies.js';

export function createBot(services: ModulePackageServices, reader: EventReader = fetchEvents, assistantFetch?: typeof fetch) {
  let settings = settingsSchema.parse(definition.defaultSettings), revision = 0;
  let runtime: BotModuleContext | undefined, stopSchedule: (() => Promise<void>) | undefined;
  let assistant: StaffAssistant | undefined;
  const staffChannels = () => settings.assistant ? [settings.assistant.channelId] : [];
  const replyGate = new EventReplyGate();
  const apply = async (input: unknown, nextRevision: number) => {
    const next = settingsSchema.parse(input);
    if (next.mode === 'fixtures') for (const channelId of next.staffChannelIds) await services.validateDestination(channelId);
    const staff = next.assistant;
    if (staff) {
      if (staff.guildId !== runtime?.guildId) throw new Error('The staff assistant must use the connected server.');
      await services.validateDestination(staff.channelId);
    }
    await assistant?.stop();
    assistant = staff && runtime ? new StaffAssistant(runtime, staff, async () => {
      const state = await services.store.getModule(definition.manifest.id);
      return state.enabled && state.appliedEnabled && !state.applyError && state.desiredRevision === nextRevision
        && state.appliedRevision === nextRevision && staffChannelExcluded(services.store, staff.channelId);
    }, assistantFetch) : undefined;
    await stopSchedule?.(); stopSchedule = undefined;
    settings = next; revision = nextRevision; replyGate.clear();
    if (runtime && settings.mode === 'api-readonly') stopSchedule = await scheduleHourlyRefresh(runtime, revision);
  };
  const requireFixtures = () => { if (settings.mode !== 'fixtures') throw new Error('Choose fixture mode first. The live API is not connected.'); };
  return {
    ...definition,
    async start(context: BotModuleContext) {
      runtime = context;
      await apply(context.settings, context.revision);
      context.onJob('refresh-fixtures', async job => {
        requireFixtures();
        const input = definition.jobSchemas['refresh-fixtures'].parse(job.payload);
        if (input.revision !== revision) throw new Error('Settings changed. Request a new fixture refresh.');
        const created = await refreshFixtures(context.data);
        return `Fixture refresh complete. ${created} new announcement previews. Nothing was sent.`;
      });
      context.onJob('refresh-api', async job => {
        if (settings.mode !== 'api-readonly') throw new Error('Choose API read-only mode first.');
        if (definition.jobSchemas['refresh-api'].parse(job.payload).revision !== revision) throw new Error('Settings changed. Request a new API refresh.');
        const result = await refreshLive(context.data, revision, job.id, async window => {
          // Resolve only after the cache is invalidated and the refresh is claimed. Never retain a key between jobs.
          let key: string;
          try { key = await context.secrets.get('GG_API_KEY'); }
          catch { throw new EventReadError('auth', 'The API key is unavailable. Ask an owner to check Manage secrets and the server encryption configuration.'); }
          if (!API_KEY_PATTERN.test(key)) throw new EventReadError('auth', 'The API key has an unsupported format. Ask an owner to replace it in Manage secrets.');
          return reader(key, window);
        });
        if (result.state !== 'ready') throw new Error(result.message);
        return `API refresh complete. ${result.events.length} public occurrences cached. No announcements or writes were made.`;
      });
      const upcomingReply = async () => {
        try {
          if (settings.mode === 'api-readonly') {
            const stored = await context.data.get<LiveSnapshot>('api-snapshot');
            return formatLiveEvents(stored ? liveView(stored.value, revision) : null);
          }
          if (settings.mode !== 'fixtures') return 'GottaGacha events is not connected yet. Staff can configure read-only browsing in the dashboard.';
          const snapshot = await context.data.get<FixtureSnapshot>('fixture-snapshot');
          return formatFixtureEvents(snapshot?.value ?? null);
        } catch {
          context.logger.error('Events cache could not be read.');
          return formatLiveEvents(null);
        }
      };
      context.onCommand('events upcoming', upcomingReply);
      context.onBotMention({ access: 'member' }, async message => {
        if (settings.assistant?.channelId === message.channelId && (replyTarget(message) !== undefined || staffIntent(message.content, message.mentionsBot))) return;
        if (settings.mode === 'disconnected' || !asksForEvents(message.content) || !replyGate.allow(message)) return;
        await message.reply(await upcomingReply());
      });
      context.onCommand('events draft', async command => {
        if (settings.mode !== 'fixtures') return 'Draft previews require fixture mode. Publishing is unavailable.';
        const id = command.options.id;
        if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return 'Use the review ID from the draft reply.';
        const draft = await context.data.get<Draft>(`draft:${id}`);
        return draft ? renderDraft(draft.value) : 'That draft is unavailable or expired. Drafts last 24 hours.';
      });
      context.onComponent({ channelIds: staffChannels, access: 'member' }, async event => {
        if (assistant) await assistant.interact(event);
        else await event.notice('The staff event assistant is off.');
      });
      context.onMessage({ channelIds: () => settings.mode === 'fixtures' ? settings.staffChannelIds : staffChannels(),
        get access(): 'admin' | 'member' { return settings.mode === 'fixtures' ? 'admin' : 'member'; }
      }, async message => {
        if (assistant) return assistant.receive(message);
        // The shared subscription now accepts schedule readers. Keep fixture drafts admin-only.
        if (settings.mode !== 'fixtures' || !message.access || !canMutate(message.access) || !message.channelId || !/^event:\s*/i.test(message.content)) return;
        const draft = await saveDraft(context.data, { ...message, channelId: message.channelId });
        await message.reply(renderDraft(draft));
      });
      context.track(async () => { await assistant?.stop(); await stopSchedule?.(); });
    },
    applySettings: apply,
    async stop() {
      replyGate.clear();
      await assistant?.stop(); assistant = undefined;
      await stopSchedule?.(); stopSchedule = undefined;
      runtime = undefined; settings = settingsSchema.parse(definition.defaultSettings); revision = 0;
    }
  } satisfies BotModule;
}
