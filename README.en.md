# DSH Canvas (dsh-dsbcanvas)

The infinite-canvas plugin for the DSH desktop app. It shares one codebase and one plugin ID, `dsb-canvas`, with the [DS Bot canvas](https://github.com/speruu/dsb-canvas): arrange references, crop, lay out boards, and wire text, image and video generation into node workflows, with multi-channel model settings and project import/export.

**Source version 1.2.3** — public releases are published separately. Video models support extra resolutions, price lookup and tiered estimates. Outpainting and restyling now show costs before processing. Video modes follow model capabilities and let you reorder frames. Configured channels stay visible when credentials are missing. Adds outpaint and image restyle, a reference picker with search plus source and favourite filters and reorderable picks, and a result-node side-by-side compare that saves a composite behind an overwrite guard. Canvas imports keep original PNG/JPEG/WebP up to 64 MiB, and references above 7 MiB use an automatic proportional copy. Channel capability and generation quality vary by provider. Each submission is confirmed on its own from the canvas dock, and once a request is accepted you can change the copy or references and submit again right away; channels run at their existing concurrency limit and queue the rest, local subscriptions queue one at a time, and after an interruption you reconcile existing records before continuing instead of resubmitting. The 4K image wait limit is now 5 minutes instead of 3, and a 502 means reconcile the billing and run records first — nothing is resubmitted automatically. The 1.1.0 starting points, shared style, upstream tracing and local web preview stay in place. The latest installable build is still [v1.0.0-alpha.1](https://github.com/speruu/dsh-dsbcanvas/releases/tag/v1.0.0-alpha.1) (`dsb-canvas-1.0.0-alpha.1.tgz`).

> 1.0.0-alpha.1 is a preview: host compatibility, two-way project migration and panel slots were verified in an isolated environment, but **installation in a real DSH client has not been accepted yet**, and real channel generation, subscriptions and billing are unverified. Until 1.2.0 is published publicly, follow the install steps with the 1.0.0-alpha.1 archive.

## New in 1.1.0

- **Starting points**: multiple template routes grouped by product images, posters and key visuals, social content, video motion and long detail pages. Choosing one only builds a local draft; it calls no generation service and writes no project file — confirming the draft is the outer layer's job.
- **Brief and one shared style**: one brief plus a preset style carries across the templates you picked, instead of rewriting copy per image.
- **Find a node and trace its upstream**: locate nodes by name and type, then walk the links back to where the input came from before you change anything.
- **Local web preview**: a third entry point that needs no host plugin — build the canvas as an offline package and open the same canvas in a local browser. No network, no local CLI scan, and simulation only until a channel is configured. Loopback-only, never shipped with the plugin.

## Install in DSH

1. Build in this repository: run `npm ci`, then `npm run pack:hosts`; the DSH archive lands in `dist/dsh-artifacts/`. Or use the published `dsb-canvas-1.0.0-alpha.1.tgz`.
2. Open the DSH plugin manager, choose a local package, enter the full path of the tgz, then install and enable it. If this host rejects local packages or reports a missing dependency, stop — do not overwrite client files by hand.
3. **Design mode** appears in the sidebar; open it to reach the canvas.

**Each host is packaged and installed separately.** This repository produces the DSH package only; the DS Bot package is built in the [dsb-canvas](https://github.com/speruu/dsb-canvas) tree. Do not install one archive into both hosts. A wrong package usually shows up as a missing panel or a manifest validation failure.

## Where data lives

- DSH: `$DSH_HOME/data/dsb-canvas/`, or `~/.dsh/data/dsb-canvas/` when `DSH_HOME` is unset
- Canvas routes go through the DSH host connection service and inherit host permissions; no extra port is opened
- Local editing, saving and export work without a channel or subscription; real output needs your own channel

## Local web preview

A third entry point in 1.1.0: open the same canvas in a local browser with no host plugin installed.

```sh
node scripts/build-web-preview.mjs   # writes dist/web-preview/
node dist/web-preview/start.mjs      # starts the preview
```

It listens on loopback only and lets the OS assign the port; the startup log prints the address, and `/` redirects to `/?home=1`, which opens the starting-points view. Its data directory sits outside `dist` (on Windows, `%LOCALAPPDATA%\dsb-canvas-web-preview\`) and has nothing to do with either host's data. It is fully offline: no network, no local CLI scan, no real channel calls, and simulation only until a channel is configured. It is a separate entry, not a host package, and never enters the plugin archive.

## Use it in DS Bot

The DS Bot build lives in the [dsb-canvas](https://github.com/speruu/dsb-canvas) repository. Its public downloads are published there: [v0.8.0](https://github.com/speruu/dsb-canvas/releases/download/v0.8.0/dsb-canvas-0.8.0.tgz) · [release notes and checksum](https://github.com/speruu/dsb-canvas/releases/tag/v0.8.0).

1. Download the DS Bot archive from that repository and leave it compressed. Before upgrading, export important projects and keep your previous package.
2. Open **Settings → Plugins → Add plugin**. Enter `file:` followed by the absolute path of the downloaded file. On Windows you can use forward slashes.
3. Check the package name `dsb-canvas` and the version, approve the plugin when prompted, then open **Design mode** in the sidebar.

That download targets DS Bot; we recommend DS Bot 0.4.12 and Node.js 24. [Upgrade and rollback notes](docs/release.md). Each host stores its own data — move work between them with a project `.tar`.

## From assets to a short film

Import images, MP4, MP3 or WAV, open **短片剪辑** in the left toolbar, pick landscape, portrait or square, then add shots with duration, in-point and captions. Voice-over and music each have their own start and volume. Export keeps the panel visible; the available MP4 and WebM encoders depend on your runtime.

![Local movie editor with captions, two shots and a timed soundtrack](docs/assets/movie.jpg)

*Screenshots come from isolated demo projects using synthetic test assets. No generation service was used.*

## Try a product layout

### Canvas and artboards

![Four imported fragrance illustrations side by side with a shared creative brief](docs/assets/canvas.png)

*The screenshots below show the Chinese interface in isolated demo projects. Product illustrations were imported; no generation service was used.*

Drag a few images onto the canvas. These operations work without a subscription or API key.

| Task | Controls |
| --- | --- |
| Compare options | Hold `Shift` to click or drag-select top-level nodes. Choose **一键整理** to tidy them into a grid. |
| Set spacing | Open **排版** to choose columns and gap. Distribute three or more items horizontally or vertically. |
| Fine-tune positions | Guides appear at matching edges, centers and equal gaps. Hold `Alt` to pause snapping. |
| Navigate | `Shift + 2` fits the selection. `Shift + 1` fits all nodes. |
| Keep the original | Select an image, open **编辑图片**, then crop, rotate or flip and save a copy to the canvas. |

![Four selected images in a two-column grid with the alignment and spacing menu](docs/assets/arrange.png)

<details>
<summary>Image editor, asset library and projects</summary>

Crop freely or use a preset ratio, rotate by 90° in either direction, or flip horizontally or vertically. Each edit creates a separate PNG and keeps the source and its run history intact.

![Square crop handles and save-as-copy controls](docs/assets/edit.png)

Open the asset library to preview or export an original file. You can also resample an image to a PNG with a 2000, 2560 or 4096 pixel long edge. This does not increase native detail. Select images and text, open **画板排版** in the left toolbar, adjust layers and typography, then export one or all artboards as PNGs.

![Asset library with previews and export controls for each version](docs/assets/detail.png)

Open the project menu to switch, search, rename or restore projects. Export a TAR package to move graph versions, assets and run history to a blank workspace. Configure generation sources separately on the destination machine. [Project migration](docs/stage-6.md)

![Project menu with search, recycle bin, import and export actions](docs/assets/projects.png)

</details>

## Generate from a prompt or build a workflow

Use the **Canvas** dock for prompts, ratios, batch size and references supported by the selected model. Switch to **Workflow** to start with a product scene, white-background shot, seamless texture, grayscale height map or short product video.

Select the text node to edit the brief. Simulate a run to check connections and placeholder outputs. Review the model, outgoing assets and cost before confirming real generation.

![A product scene workflow with text, image and output nodes and an editable brief](docs/assets/workflow.png)

## Connect a generation source

Open **生成设置** or **模型与接口**. Adding a channel does not switch to it. When you submit a generation request, the selected service receives your prompt and any references.

- **Local subscriptions** support separate Codex profiles and configured local text-to-image bridges. For Codex, install the CLI and run `codex login`. Image access depends on your account. Host-registered compatible subscription programs are supported; the DS Bot CLI list is read-only, and Antigravity is still experimental and needs explicit configuration.
- **Custom channels** keep independent connections, models, prices and budgets. Enter a variable name prefixed with `DSB_CANVAS_`. The host supplies the credential. Verify supported parameters and reference inputs before enabling a channel.
- **Video and voice** support text-to-video and standalone speech synthesis with compatible providers. First frames, first and last frames, and multiple references depend on the model and protocol. Workflow narration defaults to simulation. Enable channel MP3 synthesis per node and review the outgoing script and estimated cost before submitting.

Live multi-reference requests, video and voice delivery and third-party billing have limited real-world verification. [Setup and capabilities](docs/phase-b.md)

## Development and tests

With Node.js 24, run `npm ci` and `npm start` in the repository root. Open the URL printed by the development server (loopback only).

<details>
<summary>Build and contribution notes</summary>

```sh
npm ci
npm run check:privacy
npm run test:hosts
npm run test:creative
npm run build:web
npm run pack:hosts
```

Find the DS Bot archive in `dist/` and the DSH archive with the same name in `dist/dsh-artifacts/`; `npm run build:web` writes the offline preview to `dist/web-preview/`, which is not part of either plugin package. Use `npm.cmd` if Windows blocks the npm script. Run `npm test` for the canvas, workflow, starting-point and node-tracing suites. The browser tests require Chrome.

`npm run test:hosts` runs host compatibility cases against an isolated client module table by default; point `DSH_MODULES_SRC` at the official source's absolute `packages/client/modules/src` directory to use the official module loader. Record only checks that were actually run; never present an unrecorded check as verified.

### Design principles

1. **Identity and ownership** — a project is the authorization boundary. Bots and chats say who is using it and who receives the result, not what the project is.
2. **Four kinds of records** — drafts change; published image versions do not; a run freezes the graph, parameters, asset versions and adapter version; delivery freezes the actual artifact.
3. **Execution as a state machine** — what is charged, what can be retried, who resolves an unknown state, how partial success continues. A recoverable read and a possibly-billed submit are not the same action.
4. **Plugin boundary** — the UI holds no keys, touches no disk and calls no provider directly. The host authorizes and executes.

### Three rules we do not break

- **Persist the operation ID and submit intent before a paid submit.** If remote acceptance cannot be confirmed, mark it `result unknown` and resolve it by hand.
- **Pin every asset reference to a version.** Never reference "the latest output" — old images, reruns and exports must not silently change.
- **A failed status query is not a failed generation.** Unknown progress is marked `progress unavailable`, and the artifact is still collected by its original task ID.

### Check before committing

```sh
node scripts/check-privacy.mjs
```

It fails on local paths, credential patterns, emails, real API subdomains, registered channel or model identifiers and hard-coded amounts. **Never commit** `.env` files, profile data, logs, chat transcripts or screenshots containing account details.

</details>

[Report an issue](https://github.com/speruu/dsb-canvas/issues) with your version, steps to reproduce and redacted screenshots. For this package use the [dsh-dsbcanvas](https://github.com/speruu/dsh-dsbcanvas/issues) tracker. Keep credentials, account details and private assets out of reports.

[MIT License](LICENSE)
