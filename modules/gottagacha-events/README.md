# GottaGacha events

Downstream-only module for gg-bot. Created with `pnpm module:create gottagacha-events`. Default mode is disconnected and runtime enablement is off. Sources are explicitly selected fixture previews or documented API read-only browsing. Enabled API mode queues an initial refresh and refreshes hourly without an open dashboard. Community browsing only reads the cache. Fixtures never fetch the API. The separately configured staff assistant can operate with community browsing off.

## Staff forum notifications

The GG Staff worker can wake the website when a human posts in an approved request thread or adds or removes ✅, ❌ or 🗑️. The website reads the thread, verifies roles, processes decisions and sends replies. Its one-minute scheduled job remains the fallback. The worker sends only the operation and the guild, forum and thread IDs. It never fetches a ticket message or posts a response through this listener.

Opt in on the staff worker only by setting `GG_STAFF_REQUEST_WAKE` to `<application-id>:<guild-id>:<forum-id>` and restarting. The worker verifies the configured and connected identities, requests the reaction intent only for the matching binding, and resolves uncached threads and unknown reactors through Discord. The forum must be a GuildForum and the thread must be its public child. The listener uses the three scoped assistant credentials below and requires GG's canonical website origin. Keep scheduling, community browsing and logging off unless independently authorized. Exclude the parent forum before enabling message logging.

Overlapping activity gets one trailing notification per thread. A wake has up to three signed attempts with a 25-second timeout each. Busy responses wait one second. Rate limits apply across threads. On failure, scheduled processing still runs. The worker heartbeat's `requestWake` flag describes listener readiness only. Verify connectivity with the website's unmapped fixture ID. Remove the binding and restart to return to scheduled processing alone.

## Staff event assistant (v1, off by default)

The assistant is independent of the community feed. OMOBot PR #10 supplies current role IDs, buttons and modals. The local fixture suite covers the full flow through the Discord routers. A small downstream adapter verifies Discord replies and clears superseded buttons while generic SDK support is pending. The website runs the language model. Keep provider credentials on the website.

### Set up an isolated staging test

1. Use a staging deployment backed by staging data, with a separate Discord application, guild, private command channel and credentials. Both API key prefixes can reach the same database. Keep community browsing off in staging unless separately configured and authorized. Its hourly GET uses the existing community website and key.
2. Restrict channel visibility in Discord to trusted staff. Anyone in this channel can see proposals, including private booking details. Use a dedicated text channel, never a ticket, shared conversation, thread or log destination. The host checks the guild and channel type. The operator controls Discord visibility. Exclude the channel explicitly from Activity logging before entering any details and keep it excluded. The assistant checks both desired and applied message logging policy on configuration and before forwarding. The independent Gateway collector sees messages before this module and cannot retroactively remove logged content.
3. Match the website's server, command channel and writer roles. As the owner, configure these three declared values privately on the bot service using the prefix `OMO_MODULE_GOTTAGACHA_EVENTS_`. The SDK resolves them afresh for each operation. Keep the staff credentials in the bot environment to avoid any dashboard reveal. Keep separate values per environment.
   - `GG_ASSISTANT_ORIGIN` is the canonical HTTPS origin only, without credentials, path, query or fragment. Owners control the destination through the scoped secret store.
   - `GG_ASSISTANT_API_KEY` is a dedicated bearer key scoped only to `events:assistant` (optionally also `events:read`). Verify scopes at issuance. Never use a wildcard, direct write key or the community `GG_API_KEY`.
   - `GG_EVENTS_SIGNING_SECRET` matches the website's shared signing value. Use 32 random bytes encoded as hex and sign with the literal string. The bot never needs website model, database or membership credentials.
4. In the enabled Events module, choose **Staff command channel** and enter comma-separated **Writer role IDs**. The deployment supplies the guild. Only owners can change this binding. Leave out @everyone. Save and wait for the applied revision. Choose **Off** to disconnect. Fixture preview mode and the assistant are mutually exclusive. Settings version 3 preserves existing choices without opting anyone in.

### Ask and review

In the designated staff text channel, ask a question in your own words. No slash command or mention is required. Try `What can you do?` or `events: help` for examples that match your role. Use `events: shortcuts` for the longer command reference. Help stays in the bot. All dates and times use Detroit local time.

**An example conversation with the public calendar**

1. Ask `When’s the next Friday Night Magic?` to see the next date and local hours. An overnight event tells you which day it ends.
2. Use Discord **Reply** on the answer to ask `Is that every week?` or `What about next month?`. Juunnii checks the public calendar again using your original search topic.
3. To try a different title, reply `I meant Gundam TCG` or ask a full question like `Do we have an event for Gundam every Monday?`.

Only the person who asked can use a short reply, for up to ten minutes. A reply to a public result can only ask another public question. Start a separate message to propose a change.

**An example conversation for Event Managers**

1. Send `Create bi weekly events on Wednesday starting this week for PC and PJs`.
2. If this Wednesday has passed, the assistant proposes a new start. Use Discord **Reply** on the newest question to say `yes` or give another date. A yes here accepts the proposed date only.
3. Reply to each new question with the missing details. These can include the end date, start and finish times, venue space, public or private visibility, seats per date and a description. Use `unlimited` for open capacity or `skip` when asked for a description. **Answer** opens a form if you prefer.
4. Read every date on the preview. To change something, reply to the preview or use **Edit**. Only the original Event Manager can use **Confirm** to save. **Cancel** discards the proposal.

Each new question or preview has its own ten-minute review window. Reply directly to the latest card, even when you only need to send a number. Standalone answers, forwarded messages and replies to another conversation cannot update the draft. A change to a message you already sent does not edit a proposal.

#### Public schedule

| Ask | What to expect |
| --- | --- |
| `Anything going on tonight?` | Today’s evening schedule |
| `What’s happening this weekend?`, `What events do we have next Wednesday?` | A weekend or a named day |
| `What's on today?`, `Events tomorrow?`, `Events on 2027-04-16` | One day |
| `events this week`, `events next week` | Today through Sunday, or next Monday through Sunday |
| `events this month`, `events next month` | Today through month end, or all of next month |
| `events 2027-03-01 to 2027-04-30` | An inclusive range of up to 93 days |
| `When is Smash?`, `What time does FNM start?` | The next public match or a suggestion if the title is unclear |
| `How often do we have Gundam TCG?`, `Do we play Gundam on Mondays?` | Upcoming dates and any pattern the calendar supports |
| `find event: Smash` | Literal title matches with GG event IDs for precise changes |

Questions can use common abbreviations and minor misspellings. A related listing is only a suggestion. Search looks ahead up to 365 days and uses public titles of up to 100 characters. Use `find event:` for a case-insensitive literal search and IDs. Keep the question on one line without Discord mentions or links. Ask again to see changes. Earlier replies are snapshots. A repeating pattern covers the dates on the calendar and does not guarantee future dates. An empty public schedule does not establish space availability.

#### Event Manager proposals

For a single event, try `Create a private booking tomorrow at 6 pm`. For a regular group, ask for weekly or every-other-week dates. New conversational groups use independent dates so a public session can move without shifting the others. Older repeating events can share one ID and still require a whole-series change.

**Optional shortcut for a list of dates.** For monthly tournaments or irregular schedules, use `create dates:` with a title, public or private visibility, one active space key, seats per date (1–500 or unlimited) and 2–24 distinct future dates within 365 days. The dates can span months and have different hours. Each session starts and ends on the same Detroit day. Send the whole list in one message. Keep the receipt with each date's ID. Only public events can be moved from Discord.

```text
create dates: Smash | public | tabletop | 32 | 2027-03-05 18:00-21:00, 2027-03-20 17:00-20:00, 2027-04-16 18:00-21:00
```

For a regular tournament group, replace the list with `weekly` or `biweekly` and an inclusive cutoff date. This example produces seven individually editable dates, including April 16.

```text
create dates: Smash | public | tabletop | 32 | biweekly 2027-03-05 through 2027-05-28 18:00-21:00
```

The separate `WhoComing tournament:` prefix requires one public date and an explicit capacity of 1–500. Verify the website's registration and mode labels. Only the website handles registration.

#### Moving a public event

Try `Move Smash to March 6 from 7 to 10 pm`. Use the exact public title and give the new date with both times. When that title has one upcoming public date, the website finds it and shows it on the preview. With several dates it lists them and asks which one to move. You can also name the original date yourself, as in `Move Smash on March 5 to March 6 from 7 to 10 pm`. If multiple events match on one day, use the GG ID from the question to identify the right one. Say “the whole series” explicitly for a group change. Check the scope and all affected dates in the preview.

`Can you move that event to Jan 14 from 8 to 9:30 pm?` also starts a draft. The assistant cannot see which event an earlier answer mentioned, so it keeps your new date and hours and asks for the title. Reply to that question with the exact title. A pointer such as “that event”, “this tournament” or “it” needs an event word, a calendar date or a clock time. `Move this to Wednesday` stays ordinary conversation. Today’s event can still be moved after it starts, and the preview says so. An event with guests signed up on WhoComing can move too. The preview shows how many are signed up and that they may be notified.

For the shortcuts below, use `find event: Smash` and copy the GG ID in place of `ID`. Use the original date first, then the new date and both times. Use the same date twice for a time-only change. The examples below are alternatives.

| Goal | Message |
| --- | --- |
| Change the hours of one event | `move occurrence ID 2027-04-16 to 2027-04-16 19:00-22:00` |
| Move just that date to Saturday | `move occurrence ID 2027-04-16 to 2027-04-17 19:00-22:00` |
| Shift the entire group by one day | `move series ID 2027-03-05 to 2027-03-06 18:00-21:00` |

`reschedule` also works in place of `move`. For a whole group, supply the earliest date and its ID. All members must still be in the future. The new hours apply to **every** selected date, even when the original hours differed. Check each before-and-after line. The website can block a change for protected registrations, a stale original date, a conflict or an unsupported repeating rule. Use **GG Admin → Events** to review blocked events and rosters. Avoid creating a duplicate to work around a blocked move.

A production move can trigger WhoComing guest notifications. The Discord receipt confirms the GG calendar update. Verify registration sync separately in GG Admin. Existing WhoComing repeating records with rosters tied to each date can only change hours as a series.

#### Reviewing changes

**Answer** and **Edit** open a form. If you started with the structured `create dates:` or `move occurrence` / `move series` shortcut (including the `reschedule` alias), paste the complete replacement command. To target a different event or switch between a single date and the entire group, cancel and start a fresh proposal. For an ordinary proposal a correction such as `Keep the same dates and change every session to 7 to 10 pm Detroit time` works. The latest card replaces the earlier proposal. Only the original writer with a current role can use the controls. **Cancel** discards the proposal. **Confirm** on an eligible production card applies a real calendar change.

Keep customer follow-ups in the request thread. The matching website release adds a **For review only** note when it detects a schedule change. Check each date against the customer's latest message. If they give a new start time without an end time, confirm the full time range. Ask whether proposed dates are alternatives or all required.

Accepting the request starts planning. It never reserves a space. A customer message or an edit to a Discord post cannot reschedule a booking. Once the host and staff agree, use only the event ID and schedule in the assistant channel. Keep customer contact details out of commands. Check the receipt before confirming the new time with the host in the ticket.

The assistant accepts a single leading bot mention. It ignores ordinary conversation, typed decisions, DMs, bots, webhooks and other channels. The community mention and slash-command paths still use only the cache. The bot displays the website's exact previews and receipts. It never constructs links, runs a model or writes to the calendar directly.

The signed request uses the Discord message or interaction ID. It has a 16 KiB body limit, no redirects, a 30-second attempt deadline and at most one retry within 65 seconds. Retries sign identical bytes with a fresh timestamp. Short rate limits wait for Retry-After. Longer ones pause the actor locally. After an inconclusive decision the card closes. Check the website with staff before proposing anything again. Never retry a potentially successful confirmation as a new event.

A guild-scoped ten-minute claim records only that the incoming message ID was seen. Short public follow-ups use a separate, bounded memory of the reader, sent message ID and search topic. It holds at most 250 results for ten minutes and clears on restart or reconfiguration. The bot never reads titles from a response to decide what to search or change. Actor, action, control and modal bindings stay in worker memory until expiry, replacement, restart or settings change. The website owns replay and transaction safety. Old controls can remain visible after an outage or restart but no longer authorize an operation. Request a fresh review. Failed or oversized responses cannot produce a partial review. All Discord replies, updates and notices suppress mention and reply notifications.

### Acceptance still required

The website team must apply its rescheduling migration and release the matching signed route before this version of the staff assistant is enabled. Preserve confirmed creation records for group membership. Verify a public read and a cancelled preview first. To roll back, turn the staff command channel off. The separate forum listener can stay enabled.

Run `pnpm exec vitest run --project unit modules/gottagacha-events/tests` for offline fixtures and `pnpm test:integration tests/integration/gottagacha-events.test.ts` for Discord routing with local PostgreSQL and PocketBase. Before any separately approved rollout, exercise the signed route with staging readers and writers. Check a public series spanning a Detroit clock change, busy space, role removal, double click, stale edit, cancellation and a private booking. Verify the public site, metadata, RSVP and calendar feeds contain no private details. Check service health and storage traffic under the expected load. Each accepted message adds a claim, two settings checks and three scoped lookups. Decisions and modal submissions repeat the checks and lookups.

## Ask Juunnii about community events

With the module enabled in API read-only mode, mention the bot and include the word **event** or **events**, for example `@Juunnii events` or `@Juunnii any events coming up?`. Select the actual bot mention in Discord; typing its display name alone does not trigger a reply. `/events upcoming` remains available and uses the same response.

Replies group up to five events by day, with readable venue-local times, locations and the last check time. They use the existing hourly cache and never request the API or credentials on a member's behalf. This is keyword-based browsing, not a conversational assistant or date-filter parser. Expired or unavailable data gets a clear explanation; fixture mode always labels its samples.

Members can ask in guild channels the bot can access. Bot/webhook messages, DMs, ordinary unmentioned messages, other bots' mentions and words such as “eventually” do not trigger browsing. Fixture `event:` staff drafts retain their admin-only channel rules and do not also receive a list. To limit repetition, mention replies have a 30-second per-member cooldown, a 10-second per-channel cooldown and two-second module-wide spacing. Accepted message IDs are remembered for ten minutes. These bounded in-memory limits reset on settings changes or restart; suppressed requests receive no reply. Accepted mentions require a cache read, so allow storage-budget headroom for member traffic.

The bot needs View Channel, Send Messages and Read Message History in the channel, plus the already declared GuildMessages and MessageContent intents. Discord requires Read Message History for message replies. This module uses the merged OMOBot explicit-mention subscription API; bot and dashboard should be built from the same release. No new database migration, secret or event API permission is required.

## Try the safe foundation

Build both services. In Modules, enable GottaGacha events. Open its page, select Fixture preview and save. After settings apply, refresh sample events. `/events upcoming` shows labeled samples; repeated refreshes retain one announcement preview per sample ID/revision/status for seven days. These previews are never sent to Discord. This retention-limited preview mechanism is not production delivery deduplication.

Optionally choose staff text channels. Admins/owners can send:

```text
event:
Title: Sample game night
Starts: 2030-05-10T18:00:00-04:00
Timezone: America/Detroit
Location: Sample gathering space
```

The parser requires labeled lines, an explicit timezone and matching offset. It reports missing/ambiguous fields rather than guessing. Only parsed fields and validation issues are retained for 24 hours, with author/channel IDs for review. Unrecognized raw text is not stored. Replayed message IDs reuse the same draft. Use `/events draft id:<review-id>` or the admin-only dashboard list. These are fixture drafts with no publishing path. Ordinary messages without a bot mention or staff draft prefix are ignored.

## Documented API read-only browsing

The supplied events integration guide establishes `/api/v1/events` as the authenticated GET endpoint. The client uses `https://www.gottagacha.com/api/v1/events`: a credential-free check on 2026-10-11 confirmed the documented apex hostname returns HTTP 307 to this canonical hostname. Calling it directly avoids forwarding credentials through redirects. Any further redirect is rejected once with an endpoint error, without exposing the Location header or response body. Public reference: [API docs](https://www.gottagacha.com/api/docs). The guide includes privacy fields missing from the public OpenAPI Event schema; this adapter requires explicit `isPrivate` and `isActive` booleans and fails closed when they are missing.

For a separately authorized rollout, issue a least-privilege key with only `events:read`. An owner can save it through **Manage secrets** on this module’s page or Modules card, using the declared `GG_API_KEY` field. Alternatively, keep `OMO_MODULE_GOTTAGACHA_EVENTS_GG_API_KEY` privately on the bot service as an explicit environment fallback. Do not put values in chat, ordinary settings, jobs or records. Both `gg_test_` and `gg_live_` keys access the same database; the test prefix does not provide a sandbox. Fixture mode requires no key.

Enable the module, select **GottaGacha API (read-only)**, save, and wait for applied settings. The bot refreshes automatically at startup and hourly; no additional setting is needed. An administrator can also choose **Refresh from GottaGacha** for urgent changes. The worker requests today through six days ahead in America/Detroit, always supplying both inclusive date bounds so the API expands recurring events. It sends no `limit`: the API applies that option to database rows before expansion. There is no documented cursor or detail GET endpoint. `meta.total` counts source rows, not occurrences, so the dashboard describes returned public occurrences without claiming complete pagination.

The adapter accepts at most 1 MiB and 1,000 occurrences per response. Missing fields, duplicates and dates outside the requested range reject the entire response. Private and inactive events are filtered before persistence. Only public title, date/time, location, IDs and update timestamp are projected, with at most 40 occurrences and 24 KB of event data. Descriptions, creator IDs, zones and private booking content are never retained. A bounded display is labeled as a selection. Occurrence identity is `id:eventDate`, preserving multiple occurrences of a recurring series.

Each GET has a ten-second deadline including the response body, at most three attempts and a 35-second overall deadline. Only network and 5xx read failures retry, with bounded backoff. Authentication/scope/schema failures do not retry. HTTP 429 honors numeric `Retry-After` and persists a cooldown of at least one minute. Every refresh has a persisted one-minute minimum cooldown, even across process restarts/settings changes. Revision checks and optimistic record updates fence stale jobs and concurrent refreshes. A job replay reuses its saved result.

A refresh clears the old public projection before network work. Failure or an interrupted job leaves events unavailable. Successful results remain visible for at most 75 minutes, allowing a 15-minute worker delay beyond the hourly interval, and are hidden after a settings revision change. At venue midnight, yesterday's events are filtered while the actual cached date range remains visible until the next refresh. The single scoped public cache record remains stored until replaced; expiry controls display, not record deletion. Dashboard reads, mention replies and `/events upcoming` use only this cache and show when it was checked. Times remain venue-local America/Detroit wall times, without inventing UTC offsets at DST transitions. Cancelled events disappear from the list, so absence is never treated as proof of cancellation. Changes can lag until the next successful refresh. The page shares the framework workspace snapshot for settings and checks the public cache every five minutes while visible and active. A local timer hides expired events between checks.

The module schedules durable jobs for the current and next UTC hour with idempotency keys containing the settings revision and hour. A tracked timer replenishes them hourly; DST does not alter elapsed cadence. Restart reuses the current hour's job, including its completed/failed result, and resumes future scheduling without replaying missed hours. Each automatic job expires one hour after its due time. A queue outage gets at most three attempts spaced a minute apart, then the next hourly attempt. API failures cannot break the schedule. Disabling the module, changing source or stopping the worker disposes the timer and waits for any enqueue in flight. Previously queued jobs cannot fetch under a new settings revision. Manual and automatic jobs share the persisted cooldown and concurrency checks.

## Dashboard secret configuration

An owner can save or replace the key from **Event credentials → Manage secrets** on the events page, or from the module’s card. The field uses a password input, clears after saving, and displays a mask for the stored value. **Show** explicitly requests the value; **Hide**, closing the control, navigation, hiding the tab and a 30-second timer clear it. Admin/viewer access alone cannot manage or reveal secrets. Ordinary settings and status responses never contain the value.

The shared framework encrypts the value with AES-256-GCM, bound to guild/module/declared name. Bot and dashboard must receive the same dedicated `MODULE_SECRET_ENCRYPTION_KEY` before storing or using dashboard values. See [module secret configuration and rollout](../../docs/MODULE_SECRETS.md). Keep the encryption key separate from the database and session key. Changing it does not re-encrypt existing values.

Each manual or automatic refresh resolves `await context.secrets.get('GG_API_KEY')` after claiming the refresh and clearing its old public cache. No credential is retained between jobs or fetched directly by the scheduler. A replacement applies to the next job; a request already running may finish with the previous value. **Delete and disable** blocks even an existing environment key. **Use environment** explicitly restores fallback; the dashboard cannot reveal that separate process's environment value and reports its availability as unknown. Corrupt ciphertext or encryption problems fail closed. Missing/disabled/invalid-format keys produce a sanitized unavailable-cache result without contacting the event API. The module can be enabled and configured before the key is supplied; an active module is not proof that its API credential works.

## Direct API writes and RSVP

Legacy direct creation lacks an idempotency guarantee. The assistant uses only the separate signed workflow. It never falls back to legacy create, change or delete operations.

RSVP is deferred to a later Discord-native feature. It can use Discord identity and module-scoped occurrence records without requiring a GottaGacha member API. Capacity rules, visibility and event changes will be specified when that feature is requested. Cross-system member linkage or RSVP synchronization remains out of scope; obtain that API contract only if such synchronization is later requested. The labeled fixture parser stays separate from website proposals.

## Remaining gates

The merged request-budget framework uses one combined 30-second worker poll and independent 20-second lease renewal. Settings and jobs may take roughly 30 seconds plus processing time; use Refresh workspace to check applied settings sooner than the one-minute dashboard refresh. The old 1,080/hour idle estimate is superseded by instrumented workload tests in docs/POCKETHOST.md. Additional event jobs, fixture previews, dashboard interactions, viewers and failures still consume requests and need a realistic deployment budget. The current clients require the module-secret storage migration, matching hooks, readiness with trafficProtocol:1 and secretsProtocol:1, and a shared encryption key for dashboard-stored values before deployment. This task has not verified hosted capabilities or sustained health. The earlier budget hook-only rollout does not cover this release.

Live announcements depend on upstream reusable delivery/reconciliation support. Preview records cannot replace it. Discord-native RSVP is deferred and does not block this read-only slice. Deployment and real publishing require separate authorization.
