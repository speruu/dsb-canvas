# dsb-canvas

An infinite canvas inside DS Bot for making images, video and voice-over. Materials, prompts and results all live on the same canvas: wire nodes together, generate, preview in place, export when you are done.

> **A plugin built for [DS Bot](https://github.com/Fei-Craft/DS-Bot).** It uses DS Bot's UI plugin mechanism (`dsBot.ui` plus sidebar and main-area slots) and the host's same-origin routes — not the DSH plugin format. The full interface only appears inside DS Bot; a plain DSH install will run, but it cannot show this canvas.

[中文](README.md) · **English** · [Roadmap](ROADMAP.md) · [Desktop acceptance](docs/acceptance-0.5.4.md)

![dsb-canvas canvas](docs/assets/canvas.png)

## What it does

- **One infinite canvas** — drag, zoom, pan with space; materials, prompts and generation nodes sit on the same board instead of scrolling through chat history.
- **Two ways to work** — use **Canvas** for quick prompt-to-image runs, or switch to **Workflow** and chain `material → image → video → voice` with nodes.
- **Three outputs** — images, video and voice-over. Images and video use whatever source you connect; voice-over goes through a compatible audio endpoint, and the workflow speech node is still simulated.
- **Results stay on the canvas** — every generation becomes an immutable asset version you can reference again, compare and export; a new run never silently replaces an old result.
- **Projects move with you** — switch between projects, export a TAR package, import it on another machine with its images, assets and run history.

## Interface

Switch between **Canvas** and **Workflow** at the top, the tool rail sits on the left, and **Details** on the right opens properties, the asset library and run history.

![Workflow view](docs/assets/workflow.png)

Projects live in the top-left corner — click to switch, create, import or export.

![Project switcher](docs/assets/projects.png)

The right panel has three tabs: properties, asset library and run history. Generation sources and canvas actions live here too.

![Details panel](docs/assets/detail.png)

## Install

Requires DS Bot 0.4.12 and Node.js 24.

1. Build from the repository root:

   ```sh
   npm ci
   npm run build
   npm pack --ignore-scripts --offline --cache dist/.npm-cache --pack-destination dist
   ```

2. In DS Bot open **Settings → Plugins → Add plugin**, enter `file:<absolute path to dist/dsb-canvas-0.6.0.tgz>`, install and enable it.
3. Open **Design mode** from the sidebar.

Export important projects and keep the previous package before upgrading, so you can roll back. See the [release checklist](docs/release.md).

## Generation sources

In the 0.6.0 preview, verify existing model endpoints and save before generating. Legacy prices are preserved. [Setup and migration guide in Chinese](docs/phase-b.md)

- **Local subscriptions** support separate Codex profiles and optional local text-to-image bridges. For Codex, install the official Codex CLI, run `codex login`, then reopen the host so it detects the login. Images come from your subscription quota, one per run.
- **Custom channel** — under Settings, enter a compatible HTTPS base URL, an environment variable name prefixed with `DSB_CANVAS_`, and a spending limit. Read the account catalog, choose verified image, video or speech models and confirm their unit prices. The settings form never stores keys; they are injected through the host's secret store.

Subscription runs go through the local CLI to the cloud, so prompts and selected references are sent to that service. A successful login does not guarantee image permission. The canvas never switches to a paid channel on its own; you can still edit, import materials and export without any source.

## Export

In the preview click **Save to this machine**; the file is written to the `exports` folder in the plugin data directory, and you can copy the verified path. Use **Save as** for another folder — the host shows its own save dialog.

Keep the original, or resample to a 2000 / 2560 / 4096 px long edge as PNG. Resampling does not add native detail; actual size depends on the model.

## Move a project

In **Details → Properties → Project**, export a TAR package and import it on a blank workspace on the other machine. Graph versions, assets and run history travel with it; the new machine uses its own generation configuration. [Package and checksum notes](docs/stage-6.md)

## Run the dev build

```sh
npm ci
npm start
```

Open the address printed in the terminal. On Windows, if the script policy blocks npm, use `npm.cmd ci` and `npm.cmd start`.

## Design principles

These four are load-bearing; changing them later is expensive.

1. **Identity and ownership** — a project is the authorization boundary. Bots and chats say who is using it and who receives the result, not what the project is.
2. **Four kinds of records** — drafts change; published image versions do not; a run freezes the graph, parameters, asset versions and adapter version; delivery freezes the actual artifact.
3. **Execution as a state machine** — what is charged, what can be retried, who resolves an unknown state, how partial success continues. A recoverable read and a possibly-billed submit are not the same action.
4. **Plugin boundary** — the UI holds no keys, touches no disk and calls no provider directly. The host authorizes and executes.

## Three rules we do not break

- **Persist the operation ID and submit intent before a paid submit.** If remote acceptance cannot be confirmed, mark it `result unknown` and resolve it by hand.
- **Pin every asset reference to a version.** Never reference "the latest output" — old images, reruns and exports must not silently change.
- **A failed status query is not a failed generation.** Unknown progress is marked `progress unavailable`, and the artifact is still collected by its original task ID.

## Check before committing

```sh
node scripts/check-privacy.mjs
```

It fails on local paths, credential patterns, emails, real API subdomains, registered channel or model identifiers and hard-coded amounts. **Never commit** `.env` files, profile data, logs, chat transcripts or screenshots containing account details.

## Current limits

- Images: the local Codex subscription is tested; custom channels use the compatible protocol.
- Video: text-to-video only; run history can be queried and collected.
- Voice-over: compatible audio endpoint; the workflow speech node is still simulated.
- A second real subscription, real multi-reference runs, channel billing, and full video and voice delivery have not been paid-tested yet.

## License

MIT, see [LICENSE](LICENSE).
