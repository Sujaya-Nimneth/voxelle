# Voxelle reliability and improvement plan

Reviewed 16 December 2026 at `3c84b95`. The findings and line references below describe that baseline. Application changes through `d203c5a` implement the seven workstreams. Open boxes include deployment or live verification.

## Implementation and verification

- The history store stages migration and reads the latest index on writes. The tests simulate two stores sharing one browser. Concurrent edits within the same thread still use last-writer-wins semantics.
- Voice sessions are invalidated on navigation and typed sends. Switching threads discards the unsent draft. Only the latest submitted image stays available in memory for retry. The browser asks for consent before recognition begins.
- Provider transports are injectable. Fixtures exercise signed Gemini parts, early EOF, split chunks, timeout, read failures, cutoffs, failed tool follow-ups and degraded fallback. The server uses independent terminal signals and the client settles partial replies through one pure function.
- Calendar invites use UTC instants and display the resolved local date and time. A past time explicitly requested for “today” rolls to tomorrow. Impossible dates, explicit past dates and skipped or repeated local times require clarification.
- With a clean Node 24 install, 77 offline tests passed. Lint, strict TypeScript, production build, both npm audits and all five Chromium checks including the performance diagnostic passed. The build used a synthetic HTTPS origin and both social image tags resolved to it.
- In two local Chromium samples with 98 existing messages and 12 timed deltas, the final exchange took 385 ms of scripting before memoizing rows and 169 ms afterward. Both recorded 110 additional layouts and roughly 0.48 MB of additional heap after garbage collection. These are single-run observations. Reproduce with `VOXELLE_PROFILE=1 npx playwright test performance` after building.
- Astryx found zero failures in either scan. The source scan retained one warning with 14 style and four icon findings. Keep the framework stylesheet and theme entry points, font and layout utilities, content visibility for long lists, image sizing and custom signal graphics. Non-count badges were replaced and Lucide controls use Astryx Icon.

### Deployment checks still open

No provider keys, authenticated ingress, shared Redis instance, provider billing access or deployed origin were supplied. Follow the README to smoke-test the configured model, enable quotas, set a provider spend cap and verify the published social image. Physical microphone and screen-reader validation still need real devices. The automated checks use speech doubles, keyboard navigation, a mobile viewport and reduced motion.

## Delivery order

| Priority | Change | Depends on | Exit condition |
| --- | --- | --- | --- |
| P0 | 1. Make history migration recoverable | Independent | Failed writes preserve the original history |
| P0 | 2. Isolate voice, drafts and uploads by thread | Independent | Old input cannot be submitted in a new thread |
| P1 | 3. Make stream completion and retries reliable | Reuse the hook tests from 2 | Partial replies never count as complete |
| P1 | 4. Report actual tool outcomes and validate dates | Stream fixtures from 3 | Replies, downloads and activity agree |
| P1 | 5. Restore Gemini and clarify vision support | 3 and 4 | Text, an image and a tool follow-up work with the chosen model |
| P1 | 6. Enforce API limits and update dependencies | Independent | Invalid requests stop before dispatch and dependency findings are reviewed |
| P2 | 7. Improve accessibility, performance checks and release QA | Validate after 1–6 | Repeatable checks cover the workspace and deployment |

Start with 1 and 2. Each numbered change can ship separately. Move 6 alongside the P0 work if a public deployment uses a paid key. Keep demo mode usable throughout.

Keep the current UI and the shared history filter, tool allow-list and isolated audio meter. Concentrate refactoring on the two places that decide whether a turn succeeded. An additional ESLint complexity check measured 37 for the client request callback and 32 for the Groq stream handler. These are observations outside the normal lint rules. Extract a pure turn-state reducer on the client and a shared outcome mapper on the server as part of change 3. Keep provider-specific parsing separate and inject the transport for tests.

## 1. Make history migration recoverable

**Reproduced.** With an existing legacy conversation and a simulated quota failure writing its new message record, the hook deleted the original and loaded zero messages. [useConversations.ts](../src/hooks/useConversations.ts#L41) swallows write errors and [migration](../src/hooks/useConversations.ts#L135) removes the source unconditionally.

- [x] Return explicit storage outcomes. Validate stored roles, content, IDs and timestamps before rendering. Keep recoverable records and surface a persistent warning when changes cannot be saved.
- [x] Stage and verify the new message record, then commit and verify the index before removing legacy data. Make interrupted migrations safe to retry without duplicate threads. Keep the original accessible in memory if storage fails.
- [x] Strip every image payload on write. The [current threshold](../src/hooks/useConversations.ts#L56) retains small ones. Keep a marker so reopened turns can request reattachment before a vision retry.
- [x] Test quota failures at each write, reload between steps, malformed records and repeated initialization. Verify the original survives every failed migration and a successful migration yields one thread. Preserve the existing 50-message retention policy.
- [x] Follow up with a two-tab test. The index is loaded once and each tab writes its entire cached list. Reconcile external changes before saving so a stale tab cannot silently remove a newly created thread or restore a deleted one.

## 2. Isolate voice, drafts and uploads by thread

**Reproduced with React hooks and simulated browser APIs.** Start listening in A, create B, then deliver A's final recognition event. The UI reports idle while still listening and sends the transcript in B. Mute leaves status at Speaking. Disabling automatic speech mid-request still plays the reply. Sending image A and selecting B during the stream clears B on completion.

- [x] Add a small hook test harness with controllable recognition, synthesis, storage and fetch. In [useAssistant](../src/hooks/useAssistant.ts#L141) and [recognition](../src/hooks/useSpeechRecognition.ts#L209), abort and invalidate the old session on switch, new thread, active deletion and typed override. Ignore late results and errors. Release microphone tracks and clear interim text.
- [x] Derive displayed status from active request, capture and playback state. [Mute](../src/hooks/useSpeechSynthesis.ts#L311) and Escape must settle immediately. Check the latest auto-speak preference [at playback](../src/hooks/useChatPipeline.ts#L347). Prevent replay of an older message from hiding Stop during generation.
- [x] Scope the [composer draft](../src/components/Composer.tsx#L63) to its thread. Assign attachment IDs before [file reading](../src/components/ImageDropzone.tsx#L24), carry them through optimization, and clear only the submitted ID [on completion](../src/hooks/useChatPipeline.ts#L340). Guard all late stream callbacks by request and thread.
- [x] Correct the [sidebar](../src/components/Sidebar.tsx#L106) and [capabilities](../src/components/CapabilitiesDialog.tsx#L108) privacy copy. The meter runs locally. [Browser speech recognition may send audio to a service](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition). Explain this before microphone use.
- [x] Verify all four reproductions, rapid A → B → A switching, out-of-order file reads, denied permissions and cancellation during startup. Assert zero unintended requests and no lingering microphone tracks.

## 3. Make stream completion and retries reliable

**Reproduced.** A stubbed Groq stream closed after one delta and the [route](../src/app/api/chat/route.ts#L759) emitted `done`. A read failure emitted `error` then `done`. In the latter case the [pipeline](../src/hooks/useChatPipeline.ts#L297) marked the partial reply complete and passed it to speech synthesis.

- [x] Separate provider parsing from route dispatch. Track each turn's terminal signal independently, including tool follow-ups. Define complete, interrupted, cancelled and failed outcomes shared by [stream reader](../src/lib/chatStream.ts#L45) and pipeline. Preserve the final buffered event. An error must take precedence over a later `done`.
- [x] Keep partial text marked interrupted, exclude it from history and automatic speech, and settle pending tools on cancellation. Show one appropriately labeled recovery action for the latest failed turn. [ChatLog](../src/components/ChatLog.tsx#L189) currently offers none on system errors and defines two for a final truncated reply.
- [x] Test both providers with split chunks, clean completion, early EOF, error before and after text, timeout, token cutoff, cancellation and failed second turns. Check retry sends the original user turn once and respects a rate-limit wait.

## 4. Report actual tool outcomes and validate dates

**Reproduced.** With a failed model follow-up, the calculator rejected `10 / 0` but the response said “I've calculated 10 / 0.” In demo mode “Explain React hooks” and “Turn off the fan” both turned the simulated thermostat on. A request for February 30, 2027 produced a March 2 invite while confirming February 30.

- [x] Validate arguments before execution. Replace [call-based fallback text](../src/app/api/chat/route.ts#L518) in both providers with executor outcomes. Preserve failure details and simulation labels through [tool state](../src/hooks/useChatPipeline.ts#L263) and [tool rows](../src/components/ToolEventList.tsx#L82). Describe invites as downloads awaiting import.
- [x] Replace [substring matching](../src/lib/tools.ts#L421) with bounded intent checks. Prioritize explicit scheduling over generic afternoon scenarios. Extract device, setting and state consistently. Remove invented sync, encryption and device claims.
- [x] Validate [dates and times](../src/lib/toolExecutors.ts#L431) before calendar generation. Ask for clarification on impossible or ambiguous inputs. Keep intentional relative-date behavior explicit and derive confirmation text from the resolved event.
- [x] Turn the examples above into tests. Include unknown tools, incomplete arguments, explicit past dates, leap days, midnight and daylight-saving transitions. Assert exact start and end times, truthful fallback text and no download for invalid inputs. Update tests that currently require fabricated success.

## 5. Restore Gemini and clarify vision support

**Confirmed configuration issue.** The [route](../src/app/api/chat/route.ts#L26), [environment example](../.env.example#L7) and [README](../README.md#L28) select `gemini-2.0-flash`. [Google lists June 1, 2026 as its shutdown date](https://ai.google.dev/gemini-api/docs/deprecations). A fixture also confirmed that [part extraction](../src/lib/providerHelpers.ts#L80) discards a returned thought signature before the tool follow-up.

- [ ] Test Google's suggested replacement, `gemini-3.6-flash`, against the existing endpoint and token budget. Preserve required signed parts in order on the server, separately from visible text. Update defaults and migration instructions together, preserving explicit model overrides.
- [x] Expose actual image capability before sending. Align client and server file validation. For mock, Groq and degraded fallback, show an inline explanation when vision is unavailable. Today the [Groq notice](../src/app/api/chat/route.ts#L668) only reaches the session log and mock ignores the image.
- [ ] Add offline fixtures for signed tool calls, unavailable models and image handling. Before enabling the replacement in production, run an opt-in live smoke test with text, a non-sensitive image and a calculator round trip. Assert the expected provider served each turn without demo fallback.

## 6. Enforce API limits and update dependencies

- [x] [POST](../src/app/api/chat/route.ts#L70) returned 500 for JSON `null`. Validate the body shape and final user turn before dispatch. Enforce the 8 MiB byte limit while reading, including when length is absent. Make the 4,000-character limit visible to the composer instead of silently clipping prompts. Test 400, 413, 429 and valid image-only requests with zero provider calls on rejected inputs.
- [ ] For public paid access, establish trusted client identity at ingress, shared quotas across instances and a spending limit. Keep the local demo simple. Log provider status and request IDs without raw upstream error bodies.
- [x] In a separate lockfile change, resolve the two moderate package findings from `npm audit --omit=dev`. Review [css-what](https://github.com/advisories/GHSA-2xp8-p559-r942) through Astryx CLI and [semver](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) including Sharp. Check whether the CLI can be development-only. Repeat clean install, audit and build. Runtime exposure was not established.

## 7. Improve accessibility, performance checks and release QA

- [x] [Reply announcements](../src/app/page.tsx#L205) include restored and interrupted messages. Announce new completions once, coordinate with the existing live chat log and give interruptions a distinct status. Check keyboard-only navigation, overlay focus return, mobile layouts and reduced motion against [accessibility requirements](accessibility-requirements.md).
- [x] Measure a 100-message conversation during streaming. [ChatLog](../src/components/ChatLog.tsx#L189) maps every row on updates and in-memory images outlive the request. Record render counts and memory before changing rendering. If expensive, memoize settled rows and bound retained previews while preserving retry.
- [ ] Configure [metadataBase](../src/app/layout.tsx#L23) from the deployment origin. The production build emitted `http://localhost:3000/og-image.png`. Verify deployed social image URLs. Correct the README clone URL and label [historical QA results](qa-plan.md) by revision.
- [x] Add source-aware Astryx checks to [CI](../.github/workflows/ci.yml#L38). Triage the 15 styling and 35 icon findings, including non-count badges. Review legitimate framework imports individually. Add browser smoke coverage for thread isolation, retry, downloads and keyboard controls.

## Original verification baseline and release criteria

Node 24.13.1 with a clean install passed all 63 tests in 11 suites, repository lint, strict TypeScript, the mock production build and `npx astryx doctor --built .next`. That doctor command inspected zero source files. `npx astryx doctor --built .` inspected 49 and returned one grouped warning with no failures. Repeat both checks and the full CI sequence for each change. Keep provider fixtures offline in CI.

The review used source, tests, CI, project instructions, QA documents, compiled route handlers and temporary in-memory React probes. These probes preceded the regression tests. No live provider, physical microphone, screen reader or browser performance run was performed.
