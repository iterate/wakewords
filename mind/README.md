# Wake Words in the Iterate mind

One game, one shared log at `/wakewords`, one clock and one reusable [trainer](../tools/sandbox.mjs). Opening a page, picking a word, and starting a session are reads. They create no contexts. The host routes only `/api/*` to the app's `fetch` method. An anonymous player gets no RPC access.

- [The app](app.ts) validates incoming HTTP requests in [api.ts](../web/api.ts) and appends facts. Repeated submissions use stable idempotency keys. [Study](../web/study.ts) projects the log into indexed tables. It commits its cursor and the SQL changes together. The processor publishes counts as live state.
- Feedback contains a hashed session and interaction, labels, revision, optional practice ID and timing. Recording uploads are independent. The event carries an opaque ID. The capability to retrieve a file stays private. Proposals go to the owner inbox and can never create a processor from a typed name.
- A due review starts in `/wakewords/words/<registered slug>`. The [coach](coach.ts) reduces its own [event history](loop.ts) and performs the next action only when caught up. The standard `llm-api` processor owns inference, provider retries and settlement. Its per-word configuration uses the same origin and `getSecret` reference as the audio check. It receives aggregate evidence in scheduled reviews. Owner conversations stay separate from prompt generation. The model chooses a bounded action under [training.md](../web/public/training.md). It gets no shell.
- The audio check runs separately on eligible public training clips. It sends only numbered examples to the reviewer. Storing the waveform in an LLM request event would copy voice data into the log. The app records the outcome and usage. [The trainer](../container/invoke.py) runs fixed code in `/wakewords/trainer`. [Public logs](../web/journal.ts) expose measured steps, model IDs, counters and times. Private owner text and raw provider messages stay out.
- [The edge](../web/worker.ts) serves static files and connects the app to existing R2, owner grants and a write-only metrics binding. The mind runs every chart query through its Analytics SQL reader. Its private [file adapter](../web/files.ts) uses a separate origin-bound secret. The old database remains intact and disconnected. The one-off importer is in [the migration revision](https://github.com/iterate/wakewords/commit/300cf20453e97292cf9e81d8234cf136616f6c97).

## Manual synthetic fits

One clock covers agent reviews and the lab's manual fits. A maintainer can run `node tools/bootstrap/slot.mjs experiment.json` within two minutes of an available start. Only the manifest’s SHA-256 reaches the mind. The returned `after` and `until` are UTC milliseconds. Start the fit once within that 90-second window. If it expires, record a missed slot and include a new attempt number in the next manifest. The script starts no job.

The processor accepts one claim at a time. It keeps all queued words in order, defers new starts until at least half an hour after the window closes and gives waiting reviews the next turn. This also holds if the lab goes offline. Claims require write access to the mind context. No public endpoint accepts them. An independent reproduction outside this project does not use the site's clock.

## Public access

The website supplies no mind session or general RPC client to a player. Its stateless fetch route targets one method on `/wakewords`. The [HTTP policy](../web/access.ts) checks the path, verb and body size at the edge and again inside the app. Only the fields needed for each operation reach the host.

- Guests can read published results and releases, subscribe to change notices, send ratings, submit proposals and contribute recordings with the required permission. Dashboard queries and rating writes require a published release digest. A receipt can check its own upload. There is no arbitrary append, SQL, tool, context creation or private file operation.
- Word management requires a verified OAuth identity for this origin, membership and a grant for that word. General speech services and the proposal inbox require a site owner. A vote may enqueue a review for a known word. Only the scheduled processor spends that review slot.
- The edge uses separate weighted counters for each kind of operation. The keys are hourly hashes of the network address. The website never puts them in events or charts. [Cloudflare limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) are approximate per location. Shared networks may share a budget. A busy client receives `429` and a retry delay.
- `test/access.test.mjs` checks the public interface, credential isolation, size limits, network budgets and the distinction between a word owner and a site owner. These tests use isolated services.

## Viewers

The public cover and film preload from static assets. The first Play (or a direct mic handoff) fetches a practice deck. The game asks for `play=1` and reuses unplayed seed text by ID. The full deck is available at `/api/phrases`. Each browser draws its own sequence. The score grid reads once. Opening a detailed chart subscribes to changes, closing it disconnects, and a hidden tab suspends its stream. A gallery shares one connection across all four charts.

The app shares the standard deck and public progress response for up to five seconds, invalidates both when a result changes and never keys this cache by a player or a URL. One heartbeat serves all open connections. During bursts it sends at most four updates per second per connection. A live connection holds a temporary subscription. It stores no history and only receives invalidations. The browser reconnects after missing three eight-second pulses. Opening or reconnecting reads the latest snapshot. Only a new registered word reaching its first review needs another word context.

If the router is unavailable, the static prompts, models and benchmark still work. The open tab holds the latest revision of up to 128 unsent ratings in memory. It backs off as a group, honors a busy server’s retry delay, and retries at most four at once. Closing the tab can lose unconfirmed ratings. The queue never holds audio.

Run `npm run test:viewers`. This opens 1,000 simultaneous local chart streams, checks a vote reaches all of them and disconnects the first viewer. The other 999 must stay connected through 1,000 local ratings and a correction. It also tests cover, chart and practice requests. It uses loopback with an isolated app and no external traffic. The production network has separate limits.

## Charts

[Public gallery](https://wakewords.iterate.com/charts) · [Iterate canvas](https://dash.iterate.com/wakewords) · [A single chart](https://wakewords.iterate.com/charts?panel=training&word=jeeves)

Each chart is a [widget](../web/public/js/widget.js). Select **Add to canvas** inside a widget and enter your canvas path. Alternatively, run this in the destination context in the Iterate mind.

```js
const wake = itx.cd("/wakewords").facets.get("app");
await itx.append(await wake.widget("scores"));
await itx.append(await wake.widget("training", "jeeves"));
```

The chart names are `scores`, `feedback`, `training` and `runs`. The optional word is a game slug. Training compares one word at a time and defaults to *Computer*. To get the same data without a widget, use `wake.panel("feedback", "itty")` or `GET /api/charts/feedback?word=itty`. The chart starts with a public snapshot and subscribes to app live state. On the web, one event stream refreshes all four. Viewer choices stay local. No widget gets a session identifier, owner notes or audio.

[Analytics SQL](metrics.ts) queries `metrics` through the mind. The edge writes only complete public observations. Each version has a monotonic timestamp per table and a stable observation key. `argMax` selects the most recent values, so retrying an upload or editing a vote cannot add to a denominator. Missing measurements use a sentinel and are never counted as zero. Repeated readers share a query. Older pages and links to a specific run use that same read without writing or removing measurements. During ingestion or an outage `source` changes from `analytics` to `projection` for live totals or `archive` for the synthetic benchmark. The transaction store owns identity, exact billing receipts, opt-in and references to files. Distinct browsers are a proxy for contributors. Runs include provider-reported usage, with separate labels for new prompts and new weights. If a stream breaks, the processor may estimate tokens from text length. Those counts stay separate in the run log, excluded from costs and token totals. A `wakewords/usage-estimate-identified` event can correct an earlier failed receipt by matching the original word, run, start and counts.

## Development

Node 24 or newer, `npm ci`, `npm test`, then `npm run dev`. [The loop tests](../test/loop.test.mjs) exercise each point at which a processor might restart. The [sandbox test](../test/trainer.sh) compiles the actual C99 trainer. It needs Python with NumPy and SoundFile and a C compiler. Neither suite requires a mind token or real recordings.

## Updating the hosted app

The host provides `iterate/*`. An operator with a signed-in Iterate CLI can point `ITERATE_SDK` at the kernel checkout's built `core/lib/dist/node.mjs` or use a linked `iterate/node`. The app source is on [main](https://git.iterate.com/repos/wakewords). The `userspace` branch holds only the generated ES module and WASM, pinned by commit. The video and model bundles stay out of processor loads.

1. Run `npm run mind -- status`. The tool checks the destination mind and uses the signed-in session. It shows the public API target and the current list of application contexts. A visit must leave that list unchanged. Never commit a token. The production mind has a secret named `wakewords-files` limited to the site's origin, paired with `WAKE_FILES` on the edge. Owner grants and the audio reviewer use existing private bindings.
2. Run `npm run mind -- install` after reviewing and testing a source revision. This prepares the fixed trainer, publishes a content-addressed build, installs the processor and seeds the board. Use `npm run mind -- board` to refresh just the widgets. Existing words pick up the new coach at their next review. A code update never copies old state, queues work or changes the route.
3. Deploy static or adapter changes to `iterate-wakewords` separately. Check `npm run verify:live`, the [dashboard](https://wakewords.iterate.com/dashboard) and [runs](https://wakewords.iterate.com/runs).

A fork needs its own host, mind, OAuth client, bucket and bindings. The operator command deliberately addresses the original installation. Reproducing the detector itself only requires the [published artifacts](https://wakewords.iterate.com/open), their recipes and the permitted inputs.
