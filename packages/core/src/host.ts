import type { ModuleState } from '../../module-sdk/src/browser.js';
import { moduleSecretKey } from './module-secrets.js';
import type { BotModule, Logger, ModuleConfigurationStore, Observation, CommandContext, ModuleJob, ModuleMessage, MessageSubscription, BotMentionSubscription, ComponentSubscription, ModuleComponentInteraction, ModuleCard } from '../../module-sdk/src/server.js';
import { commandAllowed, commandDefinitions } from './module-commands.js';
import { validateRegistry } from './registry.js';

/** Runtime-supplied message: sendCard posts a card namespaced to the given module. */
export type HostMessage = ModuleMessage & { sendCard?(moduleId: string, card: ModuleCard): Promise<{ id: string }> };
export type ComponentRoute = { status: 'unavailable' | 'denied' } | { status: 'accepted'; done: Promise<void> };
const componentDrainMs = 10000;

/**
 * Lifecycle operations, observations, commands, messages and jobs are serialized; a settings acknowledgement is a barrier.
 * Component interactions run outside that queue so Discord's 3-second acknowledgement is never starved; disable,
 * failed startup and shutdown stop routing them first and wait (bounded) for in-flight handlers before module.stop.
 */
export class ModuleHost {
  private tail: Promise<void> = Promise.resolve();
  private handlers = new Map<string, (event: Observation) => Promise<void>>();
  private commands = new Map<string, { owner: string; run: (context: CommandContext) => Promise<string> }>();
  private jobs = new Map<string, (job: ModuleJob) => Promise<string>>();
  private messages = new Map<string, { subscription: MessageSubscription; run: (message: ModuleMessage) => Promise<void> }>();
  private mentions = new Map<string, { subscription: BotMentionSubscription; run: (message: ModuleMessage) => Promise<void> }>();
  private components = new Map<string, { subscription: ComponentSubscription; run: (interaction: ModuleComponentInteraction) => Promise<void> }>();
  private inflight = new Map<string, Set<Promise<void>>>();
  private cleanup = new Map<string, Array<() => void | Promise<void>>>();
  private revisions = new Map<string, number>();
  private active = new Set<string>();
  private settings = new Map<string, unknown>();
  private modules: BotModule[];
  private pending = 0;
  private pendingBytes = 0;
  failures = 0;
  constructor(private guildId: string, modules: BotModule[], private store: ModuleConfigurationStore, private logger: Logger, private validateModule?: (module: BotModule) => Promise<void>) {
    this.modules = validateRegistry(modules);
  }
  private enqueue(operation: () => Promise<void>): Promise<void> {
    const next = this.tail.then(operation);
    this.tail = next.catch(() => {});
    return next;
  }
  sync(load?: () => Promise<ModuleState[]>): Promise<void> {
    return this.enqueue(async () => {
      const loaded = load ? await load() : await Promise.all(this.modules.map(m => this.store.getModule(m.manifest.id)));
      const states = new Map(loaded.map(state => [state.moduleId, state]));
      if (this.modules.some(m => !states.has(m.manifest.id))) throw new Error('Storage snapshot is missing an installed module.');
      const ordered = [...this.modules].reverse().filter(m => !states.get(m.manifest.id)!.enabled).concat(this.modules.filter(m => states.get(m.manifest.id)!.enabled));
      for (const module of ordered) {
        const id = module.manifest.id;
        const state = states.get(id)!;
        if (this.revisions.get(id) === state.desiredRevision) continue;
        try {
          if (state.enabled && (state.settingsVersion ?? 1) !== module.manifest.settingsVersion) throw new Error('Settings migration required. Restart with a compatible package.');
          const settings = state.enabled ? module.settingsSchema.parse(state.settings) : state.settings;
          if (state.enabled) {
            await this.validateModule?.(module);
            for (const dep of module.manifest.dependencies) if (!this.active.has(dep)) throw new Error('Enable required modules first.');
            if (this.active.has(id)) await module.applySettings(settings, state.desiredRevision);
            else {
              this.cleanup.set(id, []);
              const unavailable = async (): Promise<never> => { throw new Error('Module resources are unavailable in this host.'); };
              const resources = this.store.resources?.(id) ?? { data: { get: unavailable, list: unavailable, put: unavailable, delete: unavailable }, jobs: { enqueue: unavailable } };
              await module.start({ ...resources, guildId: this.guildId, settings, revision: state.desiredRevision,
                logger: { info: message => this.logger.info(`${id}: ${message}`), error: message => this.logger.error(`${id}: ${message}`) },
                onObservation: handler => { this.handlers.set(id, handler); },
                onCommand: (name, run) => {
                  if (!module.commands.includes(name) || this.commands.has(name)) throw new Error('Invalid command registration.');
                  this.commands.set(name, { owner: id, run });
                },
                onJob: (type, handler) => {
                  if (!Object.hasOwn(module.jobSchemas ?? {}, type) || this.jobs.has(`${id}:${type}`)) throw new Error('Declare each job schema before registering its handler.');
                  this.jobs.set(`${id}:${type}`, handler);
                },
                onMessage: (subscription, run) => {
                  if (!module.manifest.requiredIntents.includes('GuildMessages') || !module.manifest.requiredIntents.includes('MessageContent')) throw new Error('Message handlers require GuildMessages and MessageContent intents.');
                  if (this.messages.has(id)) throw new Error('Register one message handler per module.');
                  this.messages.set(id, { subscription, run });
                },
                onBotMention: (subscription, run) => {
                  if (!module.manifest.requiredIntents.includes('GuildMessages') || !module.manifest.requiredIntents.includes('MessageContent')) throw new Error('Mention handlers require GuildMessages and MessageContent intents.');
                  if (this.mentions.has(id)) throw new Error('Register one bot mention handler per module.');
                  this.mentions.set(id, { subscription, run });
                },
                onComponent: (subscription, run) => {
                  if (this.components.has(id)) throw new Error('Register one component handler per module.');
                  this.components.set(id, { subscription, run });
                },
                secrets: { get: async name => {
                  if (!module.manifest.requiredSecrets?.includes(name)) throw new Error('Secret is not declared by this module.');
                  if (!this.store.secrets) throw new Error('Module secret storage is unavailable.');
                  return this.store.secrets(module).get(name);
                } },
                secret: name => {
                  if (!module.manifest.requiredSecrets?.includes(name)) throw new Error('Secret is not declared by this module.');
                  const value = process.env[moduleSecretKey(id,name)];
                  if (!value) throw new Error(`Configure the ${id} module secret ${name} on the bot host.`);
                  return value;
                },
                track: dispose => { this.cleanup.get(id)?.push(dispose); }
              });
              this.active.add(id);
            }
            this.settings.set(id, settings);
          } else if (this.active.has(id)) {
            if (this.modules.some(m => this.active.has(m.manifest.id) && m.manifest.dependencies.includes(id))) throw new Error('Disable dependent modules first.');
            await this.dispose(module, 'disabled');
          }
          await this.store.acknowledge(id, { ...state, settings });
          this.revisions.set(id, state.desiredRevision);
        } catch (error) {
          if (!this.active.has(id)) await this.dispose(module, 'start failed');
          // Modules are trusted build-time packages, so their own message is the most useful thing to show the operator.
          const detail = error instanceof Error && error.message ? error.message.slice(0, 200) : '';
          await this.store.reject(id, state.desiredRevision, detail ? `Settings could not be applied: ${detail}` : 'Settings could not be applied. Check this module’s requirements, connection, and dependencies.');
        }
      }
    });
  }
  dispatch(event: Observation): Promise<void> {
    if (event.guildId !== this.guildId) return Promise.resolve();
    const bytes = Buffer.byteLength(JSON.stringify(event));
    const enqueued = Date.now();
    if (this.pending >= 1000 || this.pendingBytes + bytes > 16 * 1024 * 1024) { this.failures++; return Promise.reject(new Error('Observation buffer full.')); }
    this.pending++;
    this.pendingBytes += bytes;
    return this.enqueue(async () => {
      if (Date.now() - enqueued > 30000) { this.failures++; return; }
      for (const [id, handler] of this.handlers) {
        try { await handler(event); } catch { this.failures++; this.logger.error(`${id}: observation persistence failed; coverage incomplete`); }
      }
    }).finally(() => { this.pending--; this.pendingBytes -= bytes; });
  }
  command(name: string, context: CommandContext = { guildId: this.guildId, userId: '', channelId: null, access: 'viewer', options: {} }): Promise<string> {
    return this.enqueueValue(async () => {
      const command = this.commands.get(name);
      if (!command || !this.active.has(command.owner)) return 'This module is disabled or unavailable.';
      const module = this.modules.find(m => m.manifest.id === command.owner)!;
      const definition = commandDefinitions(module).find(c => c.name === name)!;
      if (context.guildId !== this.guildId || !commandAllowed(definition.access, context.access)) return 'Your account does not have access to this command.';
      const result = await command.run(context);
      return result.slice(0, 2000);
    });
  }
  private enqueueValue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation); this.tail = next.then(() => {}, () => {}); return next;
  }
  activeModuleIds() { return [...this.active]; }
  /** Stable, schema-validated settings accepted by the running module, not merely saved in storage. */
  activeSettings(moduleId: string): unknown | null { return this.active.has(moduleId) ? this.settings.get(moduleId) ?? null : null; }
  activeJobModuleIds() { return this.modules.filter(module => this.active.has(module.manifest.id) && Object.keys(module.jobSchemas ?? {}).length > 0).map(module => module.manifest.id); }
  hasMessageInterest(channelId: string, mentionsBot = false) {
    return [...this.messages].some(([id, m]) => { try { return this.active.has(id) && m.subscription.channelIds().includes(channelId); } catch { this.logger.error(`${id}: channel subscription failed`); return false; } })
      || (mentionsBot && [...this.mentions.keys()].some(id => this.active.has(id)));
  }
  message(input: HostMessage): Promise<void> {
    if (input.guildId !== this.guildId || !input.channelId || input.content.length > 4000) return Promise.resolve();
    const { sendCard, ...message } = input;
    // Each module receives its own view so cards are always namespaced to the module that sends them.
    const scoped = (id: string): ModuleMessage => sendCard ? { ...message, replyCard: async card => {
      if (!this.active.has(id) || !this.components.has(id)) throw new Error('Register a component handler before sending cards.');
      return sendCard(id, card);
    } } : message;
    return this.enqueue(async () => {
      for (const [id, entry] of this.messages) {
        try {
          if (!this.active.has(id) || !entry.subscription.channelIds().includes(message.channelId!) || !commandAllowed(entry.subscription.access, message.access)) continue;
          await entry.run(scoped(id));
        } catch { this.failures++; this.logger.error(`${id}: message handler failed`); }
      }
      if (!message.mentionsBot) return;
      for (const [id, entry] of this.mentions) {
        if (!this.active.has(id) || !commandAllowed(entry.subscription.access, message.access)) continue;
        try { await entry.run(scoped(id)); } catch { this.failures++; this.logger.error(`${id}: message handler failed`); }
      }
    });
  }
  /** Synchronous routing decision; an accepted handler runs immediately, outside the serialized queue. */
  component(moduleId: string, interaction: ModuleComponentInteraction): ComponentRoute {
    const entry = this.components.get(moduleId);
    if (interaction.guildId !== this.guildId || !entry || !this.active.has(moduleId)) return { status: 'unavailable' };
    try { if (!entry.subscription.channelIds().includes(interaction.channelId)) return { status: 'unavailable' }; }
    catch { this.logger.error(`${moduleId}: channel subscription failed`); return { status: 'unavailable' }; }
    if (!commandAllowed(entry.subscription.access, interaction.access)) return { status: 'denied' };
    let running = this.inflight.get(moduleId);
    if (!running) { running = new Set(); this.inflight.set(moduleId, running); }
    const tracked = running;
    const done: Promise<void> = (async () => {
      try { await entry.run(interaction); } catch { this.failures++; this.logger.error(`${moduleId}: component handler failed`); }
    })().finally(() => { tracked.delete(done); });
    tracked.add(done);
    return { status: 'accepted', done };
  }
  job(moduleId: string, job: ModuleJob): Promise<string> {
    return this.enqueueValue(async () => {
      const module = this.modules.find(m => m.manifest.id === moduleId), handler = this.jobs.get(`${moduleId}:${job.type}`);
      if (!module || !handler || !this.active.has(moduleId)) throw new Error('Module job handler unavailable.');
      const payload = module.jobSchemas![job.type]!.parse(job.payload);
      return (await handler({ ...job, payload })).slice(0, 1000);
    });
  }
  private async dispose(module: BotModule, reason: string) {
    const id = module.manifest.id;
    this.handlers.delete(id); this.messages.delete(id); this.mentions.delete(id); this.components.delete(id);
    const running = [...(this.inflight.get(id) ?? [])];
    this.inflight.delete(id);
    if (running.length) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.allSettled(running), new Promise(resolve => { timer = setTimeout(resolve, componentDrainMs); })]);
      clearTimeout(timer);
    }
    for (const key of this.jobs.keys()) if (key.startsWith(`${id}:`)) this.jobs.delete(key);
    for (const [name, command] of this.commands) if (command.owner === id) this.commands.delete(name);
    try { await module.stop(reason); } catch { this.logger.error(`${id}: stop failed`); } finally {
      for (const dispose of (this.cleanup.get(id) ?? []).reverse()) {
        try { await dispose(); } catch { this.logger.error(`${id}: cleanup failed`); }
      }
      this.cleanup.delete(id); this.active.delete(id); this.settings.delete(id);
    }
  }
  stop(): Promise<void> { return this.enqueue(async () => { for (const module of [...this.modules].reverse()) await this.dispose(module, 'shutdown'); }); }
}
