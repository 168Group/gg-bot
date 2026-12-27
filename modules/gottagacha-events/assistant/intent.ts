import { polite, scheduleQuestion, unrelated } from './questions.js';

const datedProposal = /^(?:create\s+dates\s*:|(?:move|reschedule)\s+(?:occurrence|series)\s+[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}(?:\s|$))/i;
const create = /^(?:create|add|schedule|plan|set up|host)\s+(.+)$/is;
const move = /^(?:move|reschedule)\s+(.+)$/is;
const tournamentPrefix = 'WhoComing tournament:';
const eventNoun = /\b(?:events?|bookings?|tournaments?|nights?|part(?:y|ies)|sessions?|meetups?|leagues?)\b/i;
const exactTime = '\\d{4}-\\d\\d-\\d\\d|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?|\\d{1,2}(?::\\d\\d)?\\s*[ap]m|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \\d{1,2}(?:st|nd|rd|th)?';
const eventTime = new RegExp(`\\b(?:today|tomorrow|bi[ -]?weekly|weekly|every other|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|${exactTime})\\b`, 'i');
// "Move that event to Jan 14" has no title. Forward it so the website can ask which event.
// A bare "move this to Wednesday" stays ordinary conversation.
const pointedEvent = /^(?:this|that)\s+(?:event|booking|tournament|night|party|session|meetup|league)\b/i;
const pointedTime = new RegExp(`^(?:it|this|that)\\b.*\\b(?:${exactTime})\\b`, 'is');
const eventId = /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/i;

export function staffIntent(content: string, mentionsBot = false) {
  // Only strip a sole leading mention when the host attests it is the connected bot.
  const trimmed = content.trim();
  const input = mentionsBot && trimmed.match(/<@!?\d+>/g)?.length === 1
    ? trimmed.replace(/^<@!?\d+>[,:]?\s*/, '') : trimmed;
  const text = input.replace(/^events?:\s*/i, '');
  if ((input !== text && /^help\??$/i.test(text)) || /^what can you do\??$/i.test(text)) return { kind: 'help' as const };
  if (input !== text && /^(?:shortcuts|commands)\??$/i.test(text)) return { kind: 'shortcuts' as const };
  const question = scheduleQuestion(text, input !== text);
  if (question) return question;
  const request = text.replace(polite, '');
  // Existing structured requests keep the full-replacement editor and original wire text.
  if (datedProposal.test(text)) return { kind: 'draft' as const, text, replaceCommand: true };
  const tournament = input.startsWith(tournamentPrefix);
  const proposal = tournament ? input.slice(tournamentPrefix.length).trimStart().replace(polite, '') : request;
  if (unrelated.test(proposal)) return null;
  const details = create.exec(proposal)?.[1];
  const change = !tournament && move.exec(proposal)?.[1];
  const namedMove = change && !/^(?:it|this|that|me|my|our|your|them|to|the meeting)\b/i.test(change)
    && (eventId.test(change) || eventNoun.test(change) || eventTime.test(change) ||
      /^reschedule\b/i.test(proposal) || /^(?:["“].+["”]|[A-Z][\w-]*)[?.!]*$/.test(change));
  const pointedMove = change && !/\b(?:meetings?|appointments?)\b/i.test(change)
    && (pointedEvent.test(change) || pointedTime.test(change));
  if (namedMove || pointedMove || (details && (input !== text || tournament || eventNoun.test(details) || eventTime.test(details)))) {
    return { kind: 'draft' as const, text, replaceCommand: false };
  }
  return null;
}
