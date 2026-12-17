// Recognise deliberate whole questions. The website resolves all dates, titles and event details.
const dayQuestion = /^(?:(?:show(?: me)?|list|any|what(?:s| are| do we have)?|do we have) )?(?:(?:the |our |all |any )?(?:events?|schedule|calendar|happening|going on|on(?: (?:the |our )?(?:calendar|schedule))?)(?: do we have| are there| are happening| are on| at gg)? )?(?:for |on )?(?:today|tomorrow|\d{4}-\d{2}-\d{2})(?:s (?:events?|schedule|calendar))?$/;
const readQuestion = /^(?:(?:show(?: me)?|list|any|do we have(?: any)?|what(?: is|s| are| do we have)?) )?(?:(?:the |our |any )?(?:events?|happening|going on|on(?: (?:our|the) (?:schedule|calendar))?|schedule|calendar)(?: do we have| are there| are happening| at gg)? |what do we have |anything )(?:for |on |from )?(.+)$/;
const period = /^(?:today|tomorrow|(?:this|next) (?:week|weekend|month)|(?:(?:this|next) )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{4}-\d{2}-\d{2}(?: (?:to|through) \d{4}-\d{2}-\d{2})?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?)$/;
const polite = /^(?:please\s+)?(?:(?:can|could|would|will)\s+(?:we|you)\s+)?(?:please\s+)?/i;
const datedProposal = /^(?:create\s+dates\s*:|(?:move|reschedule)\s+(?:occurrence|series)\s+[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}(?:\s|$))/i;
const create = /^(?:create|add|schedule|plan|set up|host)\s+(.+)$/is;
const move = /^(?:move|reschedule)\s+(.+)$/is;
const unrelated = /\b(?:tickets?|threads?|channels?|chats?|messages?|roles?|servers?|files?|folders?|shifts?|reminders?|users?|webhooks?|tasks?|printers?|emails?)\b/i;
const tournamentPrefix = 'WhoComing tournament:';
const eventNoun = /\b(?:events?|bookings?|tournaments?|nights?|part(?:y|ies)|sessions?|meetups?|leagues?)\b/i;
const eventTime = /\b(?:today|tomorrow|bi[ -]?weekly|weekly|every other|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|\d{4}-\d\d-\d\d|\d{1,2}(:\d\d)?\s*[ap]m|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2})\b/i;
const eventId = /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/i;

function titleQuestion(text: string) {
  if (/[\p{Cc}\p{Cf}<>@]|https?:\/\//iu.test(text)) return false;
  const named = /^find event *: *(.*)$/i.exec(text);
  const when = /^when(?: is|['’]s| do we have) (?:(?:the )?next )?([^?]+)\?$/i.exec(text)
    ?? /^when(?: is|['’]s| do we have) (?:the )?next ([^?]+)$/i.exec(text);
  const title = (named?.[1] ?? when?.[1] ?? '').trim();
  if (!title || title.length > 100) return false;
  return !!named || (!unrelated.test(title) && !/^(?:my|your|our|their|his|her|it|this|that|someone|everyone)\b/i.test(title));
}

export function staffIntent(content: string, mentionsBot = false) {
  // Only strip a sole leading mention when the host attests it is the connected bot.
  const trimmed = content.trim();
  const input = mentionsBot && trimmed.match(/<@!?\d+>/g)?.length === 1
    ? trimmed.replace(/^<@!?\d+>[,:]?\s*/, '') : trimmed;
  const text = input.replace(/^events?:\s*/i, '');
  if ((input !== text && /^help\??$/i.test(text)) || /^what can you do\??$/i.test(text)) return { kind: 'help' as const };
  const request = text.replace(polite, '');
  const query = request.replace(/[?!.]+$/, '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[’']/g, '');
  const day = dayQuestion.test(query) && (input !== text || /\b(?:events?|schedule|calendar|what|whats|happening|going on)\b/.test(query));
  if (day || period.test(readQuestion.exec(query)?.[1] ?? '') || titleQuestion(request)) {
    return { kind: 'schedule' as const, text };
  }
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
  if (namedMove || (details && (input !== text || tournament || eventNoun.test(details) || eventTime.test(details)))) {
    return { kind: 'draft' as const, text, replaceCommand: false };
  }
  return null;
}
