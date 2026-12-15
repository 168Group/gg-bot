import type { GuildStore } from '../../../packages/db/src/index.js';
import { loggingSettingsSchema } from '../../logging/shared/settings.js';

// The separate activity collector sees message edits/deletions before any module handler.
export async function staffChannelExcluded(store: GuildStore, channelId: string) {
  const logging = await store.getModule('logging');
  const safe = (input: unknown) => {
    const settings = loggingSettingsSchema.parse(input);
    return settings.excludedChannelIds.includes(channelId)
      || (!settings.events['message.edited'] && !settings.events['message.deleted']);
  };
  return (!logging.enabled || safe(logging.settings)) && (!logging.appliedEnabled || safe(logging.appliedSettings));
}
