import { MessageReferenceType, MessageType, type Message } from 'discord.js';
import type { ModuleMessage } from '../../../packages/module-sdk/src/server.js';

// Downstream bridge until the SDK exposes verified reply targets. An unrelated
// reference must never fall through to the top-level proposal parser.
const reference = Symbol('staff-card-reply');
export type CardReply = { id: string; clearButtons(): Promise<void> };
type ReplyMetadata = { [reference]?: CardReply | null };

export function replyTarget(message: ModuleMessage & ReplyMetadata) {
  return message[reference];
}

export function nativeReplyMetadata(message: Message, botId: string | undefined, available: () => boolean): ReplyMetadata {
  const ref = message.reference;
  if (!ref && message.type !== MessageType.Reply) return {};
  // repliedUser comes from referenced_message.author, even with message caching off.
  if (!botId || message.type !== MessageType.Reply || !ref?.messageId ||
      (ref.type ?? MessageReferenceType.Default) !== MessageReferenceType.Default ||
      ref.guildId !== message.guildId || ref.channelId !== message.channelId ||
      message.mentions?.repliedUser?.id !== botId) return { [reference]: null };
  const id = ref.messageId;
  return { [reference]: {
    id,
    async clearButtons() {
      if (available()) await message.channel.messages.edit(id, {
        components: [], allowedMentions: { parse: [], repliedUser: false }
      });
    }
  } };
}
