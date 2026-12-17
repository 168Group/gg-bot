// Pass deliberate questions through in the reader's own words.
// Only the website resolves dates, aliases, matches and recurrence.
const dayQuestion = /^(?:(?:show(?: me)?|list|any|what(?:s| are| do we have)?|do we have) )?(?:(?:the |our |all |any )?(?:events?|schedule|calendar|happening|going on|on(?: (?:the |our )?(?:calendar|schedule))?)(?: do we have| are there| are happening| are on| at gg)? )?(?:for |on )?(?:today|tomorrow|\d{4}-\d{2}-\d{2})(?:s (?:events?|schedule|calendar))?$/;
const calendar = /^(?:(?:show(?: me)?|list|any|do we have(?: any)?|what(?: is|s| are| do we have)?) )?(?:(?:the |our |any )?(?:events?|happening|going on|on(?: (?:our|the) (?:schedule|calendar))?|schedule|calendar)(?: do we have| are there| are happening| at gg)? |what do we have |anything (?:happening |going on )?)(?:for |on |from )?(.+)$/;
const weekday = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const dated = `(?:today|tomorrow|tonight|(?:this|next) (?:week|weekend|month|${weekday}))`;
const relative = `(?:${dated}|${weekday})`;
const period = new RegExp(`^${relative}$`, 'i');
const date = /^(?:\d{4}-\d{2}-\d{2}(?: (?:to|through) \d{4}-\d{2}-\d{2})?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?)$/;
const weekly = `(?:(?:every(?: other)?(?: week on)?|each|on|weekly on|every week,? on) ${weekday}s?|${weekday}s|every (?:other )?week|biweekly|weekly)`;
const timeFilter = new RegExp(` (?:${weekly}|(?:on )?${dated}|coming up|scheduled|at gg)$`, 'i');
const unsafe = /[\p{Cc}\p{Cf}<>@]|https?:\/\//iu;
const notATitle = /^(?:my|your|their|his|her|it|this|that|someone|everyone|we|you|they|there|to|out of|(?:an? |the )?(?:break|lunch|dinner|delivery|payday))\b/i;
const notARead = /\b(?:create|move|reschedule|cancel|confirm|edit|publish|delete|approve|emails?|passwords?|meetings?|appointments?)\b/i;
const activity = /\b(?:events?|tournaments?|games?|nights?|sessions?|meetups?|leagues?|drafts?|locals?|tcg|ccg|fnm|mtg|smash|gundam|pok[eé]mon|magic|yugioh|lorcana|commander)\b/i;
const byName = /^(?:(?:when|how often|(?:what|which) days?) (?:is|are|do we (?:have|run|play|host))|what time is|(?:what|which) date is) (.+)$/i;
const availability = /^(?:do(?:n't)? we (?:not )?(?:have|run|play|host)|is there|are there|are we (?:running|playing|hosting|having)|any) (.+)$/i;

export const polite = /^(?:please\s+)?(?:(?:can|could|would|will)\s+(?:we|you)\s+)?(?:please\s+)?/i;
export const unrelated = /\b(?:tickets?|threads?|channels?|chats?|messages?|roles?|servers?|files?|folders?|shifts?|reminders?|users?|webhooks?|tasks?|printers?)\b/i;
export type Schedule = { kind: 'schedule'; text: string; subject?: string };

// A follow-up can reuse only a single safe topic the same person actually asked about.
// Never derive it from website output, a selected result, a GG ID or a private draft.
function named(text: string, title: string): Schedule | null {
  if (!title || title.length > 100 || !/[\p{L}\p{N}]/u.test(title)) return null;
  if (/\b(?:or|and then|vs|except)\b|[|,/?]|\b[\da-f]{8}-[\da-f]{4}-|\d{17,}/i.test(title) ||
      /^(?:events?|tournaments?|anything|something|games?)$/i.test(title) || timeFilter.test(title)) {
    return { kind: 'schedule', text };
  }
  return { kind: 'schedule', text, subject: title };
}

export function scheduleQuestion(text: string, explicit = false): Schedule | null {
  if (text.length > 256 || unsafe.test(text)) return null;
  const request = text.replace(polite, '').replace(/\s+/g, ' ').trim();
  const lookup = /^find event *: *(.*)$/i.exec(request);
  if (lookup) return named(text, lookup[1]!.trim());
  const input = request.replace(/[?!.]+$/, '').trim().replace(/’/g, "'")
    .replace(/^(what|when)'s /i, '$1 is ');
  if (input.includes('?') || unrelated.test(input) || notARead.test(input)) return null;
  const query = request.replace(/[?!.]+$/, '').trim().toLowerCase().replace(/[’']/g, '');
  const range = calendar.exec(query)?.[1] ?? '';
  if (period.test(range) || date.test(range) ||
      (dayQuestion.test(query) && (explicit || /\b(?:events?|schedule|calendar|what|whats|happening|going on)\b/.test(query)))) {
    return { kind: 'schedule', text };
  }
  const title = byName.exec(input)?.[1] ?? /^what time does (.+) (?:start|begin)$/i.exec(input)?.[1];
  const search = title ?? availability.exec(input)?.[1];
  if (!search || notATitle.test(search)) return null;
  // "Do we have ...?" alone could be a supply question or ordinary staff chat.
  const eventIntent = activity.test(search) || /\b(?:play|host|hosting|playing)\b/i.test(input)
    || (/\b(?:run|running)\b/i.test(input) && timeFilter.test(search))
    || / (?:every (?:other )?(?:week|\w+day)|biweekly|weekly|coming up)\b/i.test(search);
  if (!title && !eventIntent) return null;
  if (/^our /i.test(search) && !eventIntent && !/^our next /i.test(search)) return null;
  const subject = search.replace(/^(?:any |an? |the |our )/i, '').replace(/^(?:next|upcoming) /i, '')
    .replace(/^events? (?:for|called|named) /i, '').replace(timeFilter, '').trim();
  if (notATitle.test(subject) || /^(?:going on|happening|scheduled|on|coming up)$/i.test(subject)) return null;
  return named(text, subject);
}

// Only called on a verified Discord Reply to one of this reader's public results.
// Full questions go through the same opt-in filter as new messages.
const dayName = new RegExp(`^${weekday}s?$`, 'i');
const followupPeriod = new RegExp(`^(?:(?:what|how) about |(?:is (?:it|that)|does (?:it|that) run) )?(?:on )?(${relative}|${weekday}s|every (?:week on )?${weekday})$`, 'i');
export function scheduleFollowup(content: string, subject?: string): Schedule | { kind: 'which-event' } | null {
  if (content.length > 120 || unsafe.test(content)) return null;
  const query = content.trim().replace(/[?!.]+$/, '').replace(/\s+/g, ' ');
  // Explicit title corrections are fresh searches, including after an empty result.
  const correction = /^(?:i (?:meant|mean)|it['’]s called|the (?:event|game) is called) (.+)$/i.exec(query)?.[1];
  if (correction) return scheduleQuestion(`When is the next ${correction}?`);
  const filter = followupPeriod.exec(query)?.[1];
  const frequency = /^(?:how often(?: (?:does (?:it|that) run|is (?:it|that)))?|(?:is (?:it|that)|does (?:it|that) run) (?:weekly|every week)|every week)$/i.test(query);
  const time = /^what time(?: (?:is (?:it|that)|does (?:it|that) start))?$/i.test(query);
  if (!filter && !frequency && !time) return null;
  if (!subject) {
    if (filter && period.test(filter)) return { kind: 'schedule', text: 'Events ' + filter };
    return { kind: 'which-event' };
  }
  const when = filter && dayName.test(filter) ? 'on ' + filter : filter;
  const text = frequency ? `How often do we have ${subject}?` : time ? `What time is ${subject}?` : `Do we have ${subject} ${when}?`;
  return { kind: 'schedule', text, subject };
}
