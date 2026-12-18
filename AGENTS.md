# Agent rules for this project

These rules apply to `grok-pixel-office copy`. The original `grok-pixel-office` is not an experiment area and must not be modified by experiments.

1. **Experiment small.** For each candidate method, write down the smallest test that can prove or disprove it. Do not build the full feature before the method is proven.
2. **Isolate the test.** Use temporary scripts in `/tmp`, in-memory databases, alternate ports, and disposable test automations. Never touch the user's real project data.
3. **On failure, restore.** Remove every test artifact (automations, launcher/wrapper apps, `.env` changes, test servers, debug ports), put the copy back into its pre-experiment state (keep the user's existing uncommitted work), record why the method failed, then try the next method.
4. **On success, modify the code.** A successful experiment is not finished until the method is implemented in this copy's code (backend, frontend, scripts, docs, tests) — not just left as a test script. Then run `npm run check` and the relevant e2e, and do one real end-to-end run.
5. **Integrate defensively.** Every integration needs capability detection, a clear failure path with fallback, an off switch, timeouts, and no retry/duplicate when delivery is unknown.
6. **Clean up after the proof.** Stop test servers, close debug ports, and restore the app to its normal launch. Record the method, evidence, and caveats under `docs/`.

## OpenMausBot Live Control

- The office controls **OpenMausBot** (not Grok Bot) through the official `openmausbot` CLI. Off unless `ENABLE_MAUSBOT_LIVE_CONTROL=true`.
- Send is a first-class capability (`MAUSBOT_SEND_ENABLED`, default true). The CLI's `--send-id` makes a repeat idempotent; an `unknown` delivery is never resent or handed off — check the conversation first.
- The local-cache provider still refuses Grok Bot credential stores (`~/.grokbot`, etc.) and never reads OpenMausBot's private data.
