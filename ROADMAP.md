# Remaining implementation and deployment

Updated 2026-12-26. Unchecked requirements are unfinished work. The verified first slice is described in [HANDOFF.md](HANDOFF.md).

## Setup follow-through

- [ ] Verify the working SFTP installer against the a real PocketHost instance and real Discord activation. Local complete provisioning and child-process lifecycle tests pass.
- [ ] Add PocketHost account connection to create/register deployment keys, select/create instances and restart through verified provider APIs. Today users supply a registered key; automatic hook reload is tested locally.
- [ ] Add version-aware bundle upgrades. The initial wizard intentionally refuses to overwrite differing existing hooks/migrations; identical uploads are retryable.
- [ ] Add provider-to-provider export/import with queue and session semantics. Switching profiles currently selects the target database's data and keeps the old database intact.
- [ ] Add installation-directory process locking and durable setup-job recovery. Run one managed launcher per installation directory; interrupted jobs currently retry from persisted profiles and generated keys.

## Development tooling follow-up

- [x] Integrate merged OMOBot PR #7 (`95db3e9`) to separate matched public build-asset GET/HEAD requests from application rate limits. This resolves the reproduced JavaScript/font HTTP 429 failure during mobile logging navigation while preserving page, API and auth budgets. All 24 combined downstream desktop/mobile browser cases pass, including asset bursts and Events secret controls. See docs/VERIFICATION.md.

- The events foundation browser rerun on 2026-09-30 again hit the documented lease-expiry startup failure. Process inspection identified the failed run’s orphaned local PocketBase child; it was stopped before retrying, without bypassing worker ownership.

- The demo restart/lease issue below was reproduced again during the 2026-09-29 channel-formatting preview rerun. A successful full browser suite followed by an immediate second run failed before tests with the same worker-lock error and left a PocketBase test child on port 8092. This remains separate from the logging renderer fix.
- [ ] Harden demo shutdown/restart after a terminal process-group interruption. During the theme review, two restarts of `.local/demo-pocketbase` failed at `scripts/demo.ts:21` with `Another bot worker already holds this guild lock.` after the previous demo was stopped. Process inspection found no remaining demo/PocketBase process. An isolated `.local/theme-preview` database started normally. The module verification also reproduced a startup failure leaving an orphaned PocketBase child on port 8092; stopping that confirmed test child and allowing lease expiry restored startup. Reproduce signal ordering, failed-start cleanup and lease expiry before changing the ownership logic; do not bypass the worker lock.

## GG Staff recovery (2026-12-17)

- [x] Confirm five failed renewals, rejection and ten failed Railway restarts. Verify PocketHost out-of-memory evidence and restore authenticated readiness with an approved staff-only storage restart.
- [ ] Establish what consumed the managed hook runtime memory. Collect memory telemetry and compare the provider runtime with a sustained fixture workload. Alert on stale worker heartbeats and dashboard readiness failures.
- [x] Deploy the approved recovery patch `14d3c0b` to the staff worker only. Verify one running replica, two online Gateway and forum heartbeats, revision 2 and dashboard readiness.
- [ ] Check for repeated loss over a longer period than the initial recovery verification.

## Worker lease resilience (2026-10-19)

- [ ] Review and merge the lease renewal resilience branch, then deploy with owner approval. Watch for `storage.lease.*` log lines and confirm one bot replica.
- [ ] Identify the transport failure behind the 2026-10-19 renewal loss from the new `causeCode`/`timeout` diagnostics on the next occurrence. The old logs cannot distinguish them.
- [ ] Confirm the production Railway restart policy and whether its retry counter resets after healthy runs. The manifest says 10; production was observed at 5.
- [ ] Offer the same change to OMOBot so the next upstream merge does not conflict.
- [ ] Consider returning the server-side lease expiry from `leaseRenew` so the client does not depend on a matching TTL constant. This needs a hook bundle rollout.

## Events release gates (2026-10-11)

- [x] Approve and deploy the read-only Events release after CI. PR #9 merged as `82a27de7`; both services are Online, dashboard readiness is HTTP 200 and command synchronization is logged. Persistent message caching is preserved, with no further storage/hook changes.
- [x] Privately set the same dedicated `MODULE_SECRET_ENCRYPTION_KEY` on both Railway services. The new deployment includes both configured values.
- [x] Configure the confirmed `DISCORD_APPLICATION_ID` on the bot and run the existing guild-command synchronizer. The bot uses the dashboard application-ID reference and a synchronization pre-deploy step; the new deployment logs confirm success.
- [x] Owner reports adding the API key and completing Events setup.
- [ ] Independently verify a credentialed API refresh and `/events upcoming`; local tests use synthetic responses.
- [x] Reproduce the Events API apex-to-www HTTP 307 and correct the fixed endpoint. Redirects now fail once with an endpoint error, while actual timeouts and connection failures remain distinct. No real key was accessed; fix merged in PR #10 as `dbdbe93c`.
- [x] Owner merged hourly refresh (module 0.4.0) in PR #10. Both latest Railway deployments report success and both services are Online. Independent credentialed Events acceptance remains above.

## Events mention browsing

- [x] Integrate merged OMOBot PR #9 (`969febf9`) for independent explicit bot-mention subscriptions without changing staff draft authorization.
- [x] Add downstream event/events keyword matching, shared readable cache-only replies, bounded repetition limits and a dashboard usage hint.
- [ ] Complete reviewed rollout of module 0.5.0 and verify real Discord mentions and `/events upcoming`, including channel Read Message History permission. Local synthetic Gateway and both-provider checks are recorded in docs/VERIFICATION.md.
- [ ] Measure realistic hosted member-browsing traffic. Each accepted mention adds a cache read; process-local cooldowns limit bursts but are not a hosted request-budget guarantee.

## Module credentials

- [x] Implement generic declared-module encrypted storage, owner editor/reveal controls and async next-job lookup on both providers. See docs/MODULE_SECRETS.md.
- [ ] Complete the separately authorized downstream rollout after schema/hook upgrades and matching bot/web encryption keys. Current request explicitly excludes production deployment.
- [ ] Add encryption-key rewrap/rotation tooling with verified recovery. Replacing an API credential is supported now; changing the server encryption key does not migrate existing ciphertext.

## Next implementation slices

- [x] Merge OMOBot `77c9caa` to suppress position-only channel update cascades from ticket activity while retaining meaningful channel changes.
- [ ] Verify ticket creation/deletion no longer floods Discord logs after deployment, and verify worker recovery from the pre-existing PocketBase connectivity outage.
- [x] Add independent explicit bot-mention subscriptions with per-handler member/admin access, early interest filtering and lifecycle cleanup. Host and synthetic Gateway coverage pass; domain keyword matching belongs to downstream modules and live Discord acceptance remains outstanding.
- [x] Add bounded persistent message snapshots for restart recovery and readable channel name/ID fallbacks for message logs. Both database providers, batched request budgets and local browser previews are verified; live Gateway/Discord acceptance remains outstanding.
- [x] Fix activity collector settings across installed module factories. Real provider regressions reproduced applied logging with zero captured deletion/role/voice events because runtime and module had separate repositories. Collection now reads the running host's accepted settings; production-registry capture, delivery and disable tests pass on both databases. Live Discord verification remains outstanding.
- [x] Replace raw channel snapshot dumps in Discord with compact create/delete summaries and changed-field updates. Permission overwrites use counts or readable state transitions; detailed evidence remains in the dashboard. Regression fixtures reproduce large overwrite arrays seen in production screenshots. Local verification is recorded in docs/VERIFICATION.md; live Discord rendering still needs checking after downstream deployment.
- [x] Add message edits/deletions (including bulk deletion), member nicknames, member role assignments/removals and voice joins/leaves. Ordinary new messages create no log records. Bounded-cache, missing-baseline, exclusion and dashboard coverage is verified locally; live Discord acceptance remains below.
- [ ] Add the remaining event families: member joins/leaves, server role creation/update/deletion, thread lifecycle and moderation. Add real Gateway reconnect/replay and ordering acceptance checks; current collector fixtures exercise cache resets and partial updates.
- [ ] Implement confirmed audit-log attribution and moderation correlation. Current records honestly show unknown attribution; no actor is inferred from proximity alone.
- [ ] Finish durable batching/digests and burst recovery. Current delivery claims and retry/nonce reconciliation pass local tests; this is not evidence for the full batching acceptance gate.
- [x] Implement the reusable module foundation: namespaced records on both providers, module-dispatched delayed jobs, command/intent declarations, sequential settings upgrades, dependency/execution guards, and package scaffolding/selection. See docs/MODULES.md. The original full bot acceptance gate still requires live verification and remaining logging coverage.
- [ ] Verify all routing changes against already leased work, including crash/restart during a destination change. Existing tests cover claim fencing, expiry, exclusions and recovery but do not establish every in-flight route-change interleaving.
- [ ] Expand dashboard acceptance to future event families, attribution states, access roles and degraded-state workflows. Current desktop/mobile coverage includes switches, previews and filters for message, nickname, member role and voice events.

## Deployment acceptance

- [x] Implement and measure batched worker maintenance, delivery preparation and shared dashboard snapshots on both providers. Local HTTP tests count 325/328 requests for one/two idle modules and 913 for the downstream two-module workload plus 100 changes and one open overview (peak 28/10 seconds). See docs/POCKETHOST.md for the exact workload and limits.
- [ ] Deploy request-budget hooks before clients and verify live quota use for a full hour. This requires `ready.trafficProtocol === 1`. Both budget PRs are merged, but this task has not verified hosted hooks or sustained health; current local tests do not prove live throughput. Larger bursts, more viewers and additional module operations still need a supported higher host budget or self-hosted storage.
- [ ] Verify a dedicated Discord test application/guild end to end: OAuth, command registration, membership changes, permissions, Gateway events and delivery. Configure credentials privately.
- [ ] Upload the PocketHost bundle, configure Secrets, confirm selected PocketBase version and migration startup. Official host capabilities are verified; this account's execution is not.
- [ ] Build/run the production container images and verify TLS, health probes, restart and graceful shutdown on the selected Node host. Compose manifests parse; container deployment has not run.
- [ ] Run realistic event bursts, network delays/outages, lease loss during an in-flight Discord send, long reconnect gaps and sustained observation. Local transactional correctness does not establish host throughput or loss-free Gateway recovery.
- [ ] Configure protected off-host backups and monitoring; prove restoration into a fresh instance without blindly replaying already delivered work. Current restart tests prove persistence, not backup restoration.
- [x] Verify the foundation in hosted CI: typecheck, lint, builds, 18 unit, 53 integration and eight browser tests.

## GottaGacha events (downstream)

- [x] Establish gg-bot identity, upstream boundaries, scaffolded module and fixture-only foundation. Scoped refresh jobs, preview dedupe, upcoming browsing and safe staff drafts use existing SDK capabilities. See modules/gottagacha-events/README.md.
- [x] Establish the read contract from the supplied events API guide: fixed v1 GET, bearer read scope, private bookings included, venue-local times, recurrence expansion and occurrence identity, pre-expansion limit semantics and cancellation absence. Public OpenAPI omits privacy fields; require them explicitly. Test keys share the live database. Member API/RSVP integration is deferred. Direct creation remains unsupported.
- [x] Implement the initial manual API read-only release through scoped jobs and declared bot secrets, with strict privacy validation, seven-day window, bounded bytes/occurrences, body deadlines, read retries, persisted cooldown and a five-minute public cache. This first release had no automatic polling or live sends. Local adapter/host/provider/browser verification is recorded in docs/VERIFICATION.md; credentialed API acceptance remains outstanding.
- [x] Add hourly automatic refresh through the existing scoped jobs, restart deduplication and lifecycle cleanup. Retain manual refresh, show retrieval time, extend cache visibility to 75 minutes, filter prior venue dates and check the open dashboard cache every five minutes. Rollout remains separate from local implementation.
- [x] Integrate merged OMOBot encrypted module-secret management: owner-only save/replace, masked status, explicit timed Show/Hide and deletion with disabled environment fallback. Events resolve the current key per job; the direct events-page control reuses the generic panel. Storage migration, matching hooks/capability and shared bot/web encryption key remain deployment prerequisites.
- [ ] Integrate reviewed, merged upstream scoped announcement delivery/reconciliation. Current SDK cannot send arbitrary module announcements; a substantive request is outstanding with the base task and tracked locally. Current previews never send and their seven-day dedupe is not a production delivery ledger.
- [ ] Add Discord-native RSVP later, using verified Discord member identity and scoped occurrence records. This is deferred and does not block event browsing or announcement work. No GottaGacha member/RSVP API integration is planned now; revisit its contract only if cross-system synchronization is requested.
- [x] Implement the signed staff assistant adapter and opt-in channel/role settings. Local tests cover the website signature vector, day schedules, writer-only clarification and edits, role loss, stale and blocked reviews, cancellation, public and private receipts, duplicate clicks and uncertain retries. Labeled 24-hour fixture drafts remain review-only.
- [x] Integrate merged OMOBot PR #10 (`0a512d7`) for current member roles, buttons and modals. The module uses SDK types directly. Both storage providers exercise the Discord routers with a synthetic private booking, modal acknowledgement, role loss, stale click, simultaneous confirmation and mention suppression.
- [x] Deploy the separate staff worker and dashboard with an isolated PocketHost instance. Verify storage isolation, dashboard readiness, guild command synchronization and an online Gateway heartbeat. Events and Logging were initially disabled. See the [hosted upload instructions](docs/POCKETHOST.md#gg-staff-managed-instance).
- [x] Verify the staff OAuth redirect and receive owner confirmation of dashboard sign-in.
- [x] Deploy the [request forum listener](modules/gottagacha-events/README.md#staff-forum-notifications) to the staff worker only. Verify a connected Gateway, the signed unmapped request and 18 offline fixtures. Leave website processing and its one-minute fallback in place.
- [x] Receive owner confirmation that the live staff ticket flow worked. No customer messages were generated by the test suite.
- [ ] Revisit the module listener when OMOBot supports equivalent forum subscriptions.
- [x] Coordinate the multi-date command contract with the website team. Add role-specific help, public date ranges and title search, grouped tournament proposals, and explicit moves for one date or a whole group. Verify command compatibility with synthetic inputs.
- [ ] Verify the matching website intake and scheduling release in staging. Keep alternatives distinct from confirmed dates. Test a customer correction, a single group member moving without affecting siblings, a time-only change, new conflicts, protected rosters and stale confirmations. Keep ticket replies independent.
- [ ] Support individual exceptions to older recurring calendar records when the calendar backend can preserve all other dates and rosters. Use independent grouped dates in the meantime.
- [x] Verify current effective assistant channel visibility for human members and keep the forum and threads outside command handling. Only two people have access, both Event Managers. Disabled Logging explicitly excludes the staff channel and forum.
- [ ] Recheck channel visibility on onboarding. Role overrides hide the channel from other current staff, while a member with only the default role could still see it.
- [x] Support conversational public questions, proposals, rescheduling and direct replies to the original writer's latest card. Check fresh roles and serialize competing replies, modals and decisions for that card.
- [x] Recognise natural public date, time, title and recurrence questions. Keep help concise, preserve website Markdown and verify reader-bound follow-ups without exposing draft controls or reusing IDs. Test both storage providers and paired calendar fixtures.
- [x] Reproduce the two failed live move requests from 2026-12-26. Forward pointed moves such as “move that event to Jan 14 from 8 to 9:30 pm” and prepare the matching website dialog locally: one upcoming date is selected, questions use plain dates and a pointed request asks for the title.
- [x] Release the website change (PR #57, `35d1cbb`) and then the staff worker (`ca63c93`) with owner approval. Both deployments succeeded and dashboard readiness returned 200.
- [ ] Verify a read, the two reported messages and a cancelled preview in the staff channel, and confirm the worker heartbeat from the dashboard.
- [x] Follow up on 2026-12-26: fully specified moves still failed on the live calendar. Website PR #58 lets staff move events with no assigned space, today’s started date and dates with WhoComing signups (owner decision), and reads old counts during a new review.
- [ ] Assign spaces to the older public events in GG Admin. A move of an event with no space is blocked by any overlapping event.
- [ ] Decide whether events that run past midnight should be movable from Discord. Today they return an explanation.
- [ ] Decide whether a move may resolve “that event” from the reader’s previous answer. It needs a documented contract change on the website. Today the assistant asks for the title.
- [ ] Replace the downstream reply bridge when OMOBot supplies verified reply targets and source card button removal.
- [ ] Exercise the signed route in a dedicated staging guild with staging data and independent credentials. Verify writer roles and reader denial, public recurrence across a Detroit clock change, role removal, stale edits, double clicks, lost responses and private booking isolation across listings, metadata, RSVP and ICS. Measure additional storage traffic and confirm channel logging exclusions.
- [x] Activate the owner-approved GG Staff assistant after matching website readiness. Confirm applied settings, two healthy Gateway heartbeats and continuing forum wake coverage. Keep community browsing and its credential independent. Live publication testing remains outstanding.

## Current deployment incident

- [x] Receive the separate incident recovery result: PR #5 (`df430287`) merged, with HTTP 200 bot/dashboard readiness reported by the base task. The reviewed change is integrated here.
- [ ] Verify sustained health and the two-module request budget before any future module deployment. On 2026-09-30 the dashboard was Online and usable, but the PR #4 bot deployment was Crashed after repeated `STORAGE_PROTOCOL` initialization failures (last observed error 17:33 EDT). The base task implemented PocketHost quota/cooldown mitigation in an isolated downstream worktree; rate limiting is a leading explanation, not proof of an old 429. Preserve the merged recovery work and verify the additional module polling load. This module task does not authorize production deployment.

## Explicitly deferred

- Standalone SQLite provider. PocketBase already uses SQLite internally; a direct adapter is not yet implemented.
- Automatic provider switching and cross-provider export/import. Selecting `STORAGE_PROVIDER` does not transfer data.
- Multi-guild service hosting. Each deployment is bound to one configured guild.
