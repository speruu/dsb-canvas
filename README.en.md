# DS Bot Canvas

**Turn a set of assets into product images and narrated short videos in [DS Bot](https://github.com/Fei-Craft/DS-Bot).** Arrange image and text layers, export artboards as PNGs, and edit locally with your own files. Generation services are optional.

**[Download v0.8.0](https://github.com/speruu/dsb-canvas/releases/download/v0.8.0/dsb-canvas-0.8.0.tgz)** · [Release notes and checksum](https://github.com/speruu/dsb-canvas/releases/tag/v0.8.0) · [中文](README.md) · [Roadmap](ROADMAP.md)

**Source update 0.9.0** · Share a prompt across product images, run selected branches and copy connected nodes between projects. Browse thumbnails by origin and configure image, video and audio models through 24 protocol templates. Tests use simulated services. The download above is still v0.8.0.

**New in 0.8.0** · Local video editing, workflow narration, and a host-configured CLI adapter protocol. The DS Bot account list is read-only. Antigravity support is experimental and requires explicit configuration.

![Local movie editor with captions, two shots and a timed soundtrack](docs/assets/movie.jpg)

Import images, MP4, WAV or MP3 files. Open **短片剪辑** in the left toolbar to order shots, set captions and mix audio. Keep the panel visible during real-time export. Available MP4 and WebM encoders depend on your runtime.

### Canvas and artboards

![Four imported fragrance illustrations side by side with a shared creative brief](docs/assets/canvas.png)

*The following screenshots show the Chinese interface in an isolated 0.6.7 demo project. The product illustrations were imported. No generation service was used.*

## Install in DS Bot

1. Download `dsb-canvas-0.8.0.tgz` above and leave it compressed. Before upgrading, export important projects and keep your previous package.
2. Open **Settings → Plugins → Add plugin**. Enter `file:` followed by the absolute path of the downloaded file. On Windows you can use forward slashes.
3. Check the package name and version, approve the plugin when prompted, then open **Design mode** in the sidebar.

The public download above targets DS Bot. We recommend DS Bot 0.4.12 and Node.js 24. [Upgrade and rollback notes](docs/release.md)

## DSH desktop preview

The 1.0 development branch includes a separate [DSH build](docs/dsh.md). Add the DSH archive in the plugin manager, enable it and open the design panel in the sidebar. Each host stores its own data. Use a project `.tar` to transfer work between them. Installation in an actual desktop client still needs verification.

## Try a product layout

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

- **Local subscriptions** support separate Codex profiles and configured local text-to-image bridges. For Codex, install the CLI and run `codex login`. Image access depends on your account.
- **Custom channels** keep independent connections, models, prices and budgets. Enter a variable name prefixed with `DSB_CANVAS_`. The host supplies the credential. Verify supported parameters and reference inputs before enabling a channel.
- **Video and voice** support text-to-video and standalone speech synthesis with compatible providers. First frames, first and last frames, and multiple references depend on the model and protocol. Workflow narration defaults to simulation. Enable channel MP3 synthesis per node and review the outgoing script and estimated cost before submitting.

Live multi-reference requests, video and voice delivery and third-party billing have limited real-world verification. [Setup and capabilities](docs/phase-b.md)

## Development and feedback

With Node.js 24, run `npm ci` and `npm start` in the repository root. Open the URL printed by the development server.

<details>
<summary>Build and contribution notes</summary>

```sh
npm ci
npm run check:privacy
npm run test:hosts
npm run pack:hosts
```

Find the DS Bot archive in `dist/` and the DSH archive with the same name in `dist/dsh-artifacts/`. Use `npm.cmd` if Windows blocks the npm script. Run `npm test` for the canvas and workflow suite. The browser tests require Chrome.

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

[Report an issue](https://github.com/speruu/dsb-canvas/issues) with your version, steps to reproduce and redacted screenshots. Keep credentials, account details and private assets out of reports.

[MIT License](LICENSE)
