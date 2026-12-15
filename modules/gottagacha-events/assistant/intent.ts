// Keep day reads a subset of the website's whole-question grammar. Bare dates in conversation
// are ignored. Never infer permissions, event details or confirmation from natural language.
const dayQuestion = /^(?:(?:show(?: me)?|list|any|what(?:s| are| do we have)?|do we have) )?(?:(?:the |our |all |any )?(?:events?|schedule|calendar|happening|going on|on(?: (?:the |our )?(?:calendar|schedule))?)(?: do we have| are there| are happening| are on| at gg)? )?(?:for |on )?(?:today|tomorrow|\d{4}-\d{2}-\d{2})(?:s (?:events?|schedule|calendar))?$/;
const create = /^(?:please\s+)?(?:create|add|schedule|plan)\s+(?:(?:a|an)\s+)?(?:event|booking|tournament)\b/i;
const proposal = /^(?:please\s+)?(?:create|add|schedule|plan)\s+(?:(?:a|an)\s+)?(?:public|private)\s+.+/i;
const otherRequest = /^(?:please\s+)?(?:create|add|schedule|plan)\s+(?:(?:a|an|the)\s+)?(?:(?:new|public|private|support|discord|text|voice|staff)\s+)*(?:tickets?|threads?|channels?|chats?|messages?|roles?|servers?)\b/i;
const tournamentPrefix = 'WhoComing tournament:';
const eventDetail = /\b(?:event|booking|tournament|night|party|session|today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|\d{4}-\d\d-\d\d|\d{1,2}(:\d\d)?\s*[ap]m)\b/i;

export function staffIntent(content: string, mentionsBot = false) {
  // Only strip a sole leading mention when the host attests it is the connected bot.
  const trimmed = content.trim();
  const input = mentionsBot && trimmed.match(/<@!?\d+>/g)?.length === 1
    ? trimmed.replace(/^<@!?\d+>[,:]?\s*/, '') : trimmed;
  const text = input.replace(/^events?:\s*/i, '');
  const query = text.toLowerCase().replace(/[’']/g, '').replace(/[?!.]+$/, '').replace(/\s+/g, ' ').trim();
  if (dayQuestion.test(query) && (input !== text || /\b(?:events?|schedule|calendar|what|whats|happening|going on)\b/.test(query))) {
    return { kind: 'schedule' as const, text };
  }
  // The staging pilot is an explicit proposal. GG needs the original prefix in the signed text.
  const tournament = input.startsWith(tournamentPrefix);
  const request = tournament ? input.slice(tournamentPrefix.length).trimStart() : text;
  if (otherRequest.test(request)) return null;
  const explicit = (input !== text || tournament) && /^(?:please\s+)?(?:create|add|schedule|plan)\s+\S/i.test(request);
  if (explicit || create.test(request) || (proposal.test(request) && eventDetail.test(request))) {
    return { kind: 'draft' as const, text };
  }
  return null;
}
