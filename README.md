# pi-provider-cursor

Pi package that registers a **Cursor ACP** model provider. Pi drives tool execution locally; Cursor Agent CLI is used only as the model backend over ACP.

## How it works

1. Pi loads this extension and registers provider `cursor-acp` with a static model list, without invoking the Cursor CLI.
2. On first provider use, Pi starts Cursor Agent via ACP (`agent acp`) and lazily refreshes the Cursor model list in the background.
3. On each turn, Pi sends conversation context to Cursor Agent via ACP.
4. Cursor replies with prose or fenced ` ```pi-tool-call ` JSON blocks.
5. Pi parses tool directives and executes tools itself — Cursor does not run Pi tools.
6. Explicitly invoked Pi skills and SKILL.md files read through Pi tools are replayed across incremental context syncs.

## Safety defaults

- Uses `agent acp`, not private Cursor endpoints.
- Starts Cursor in `agent` mode.
- Rejects every Cursor ACP permission request, so Pi remains the only tool executor.
- Uses an isolated empty temp directory as Cursor's cwd by default.
- Pi remains the only runtime that executes tools.

## Prerequisites

- **[Pi](https://pi.dev)** coding agent (`pi` CLI)
- **Node.js** (Pi's runtime)
- **Cursor Agent CLI** on your `PATH` as `agent` or `cursor-agent`

## Install Cursor Agent CLI

Official installer:

```bash
curl https://cursor.com/install -fsS | bash
```

Verify:

```bash
agent --version
agent models
```

Authenticate (pick one):

```bash
agent login
# or
export CURSOR_API_KEY=cursor_...
```

If `agent` is not found, ensure the install script's bin directory is on your `PATH` (often `~/.local/bin`). The provider auto-detects `agent` first, then falls back to `cursor-agent`.

## Install this Pi package

### From GitHub

Global install:

```bash
pi install git:github.com/janhoon/pi-provider-cursor
```

Project-local install:

```bash
pi install -l git:github.com/janhoon/pi-provider-cursor
```

One-off try without installing:

```bash
pi -e git:github.com/janhoon/pi-provider-cursor
```

### From a local checkout

```bash
git clone https://github.com/janhoon/pi-provider-cursor.git
cd pi-provider-cursor
pi install /absolute/path/to/pi-provider-cursor
```

### From npm (after publishing)

```bash
pi install npm:pi-provider-cursor
```

## Use in Pi

1. Restart Pi or run `/reload` after installing.
2. Select provider **`cursor-acp`** and a Cursor model (e.g. `auto`, `composer-2.5-fast`, `gpt-5.3-codex`).
3. Start a session as usual — Pi tools run through Pi; Cursor supplies model text.

List available models:

```bash
pi --list-models | rg cursor
```

Quick local dev run:

```bash
npm install
pi -e . --model cursor-acp/auto
```

The extension registers a curated static model list immediately so Pi startup stays fast. Cursor model discovery runs lazily after first provider use; if discovery fails, the static list remains active.

## Tool-call contract

Cursor must request Pi tools using tool-call-only turns:

````md
```pi-tool-call
{"name":"read","arguments":{"path":"src/index.ts"}}
```
````

Multiple `pi-tool-call` blocks are allowed in one assistant turn. A single block may also contain a JSON array of call objects. If Cursor mixes prose with tool-call blocks, the provider asks Cursor to reformat once.

Pi sends tool results back as structured blocks:

````md
```pi-tool-result
{"name":"read","ok":true,"content":"..."}
```
````

## Authentication

Cursor Agent authenticates through ACP:

- **Interactive login**: first run may trigger `cursor_login` via ACP.
- **API key**: set `CURSOR_API_KEY`, or configure Pi's provider API key for `cursor-acp`.

Sentinel values like `CURSOR_API_KEY`, `not-needed`, or empty are treated as "no key" and the login flow is used instead.

## Debugging

```bash
PI_CURSOR_DEBUG=1 pi
```

## Development

```bash
npm install
npm run check
npm run test:parser
pi -e ./src/index.ts
```

## Requirements

Peer dependencies (provided by Pi):

- `@earendil-works/pi-ai`
- `@earendil-works/pi-coding-agent`

Runtime dependency:

- Cursor Agent CLI (`agent acp`)

## License

MIT
