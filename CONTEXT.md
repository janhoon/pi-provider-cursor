# Pi Cursor Provider

This context describes the integration boundary between Pi and Cursor when using a Cursor subscription as model supply for Pi.

## Language

**Pi Harness**:
The local agent runtime that owns conversations, tool schemas, tool execution, approvals, files, subprocesses, and result handling in Pi.
_Avoid_: Cursor tools, Cursor agent runtime

**Cursor Subscription Model Supply**:
Cursor-account-backed access to the models and model variants made available by Cursor billing and model routing.
_Avoid_: Cursor tools, Cursor IDE agent

**Cursor Agent Runtime**:
Cursor's own agent loop that owns its sessions, tool permissions, workspace operations, and streaming updates.
_Avoid_: Raw model API, model provider

**Raw Model Provider**:
A provider interface where Pi sends messages and tool definitions and receives text/tool-call events without another agent runtime executing tools first.
_Avoid_: Agent bridge, CLI wrapper

**Supported Cursor Surface**:
An official Cursor integration point documented for programmatic use, such as Cursor CLI, Cursor SDK, Cursor APIs, API keys, or ACP.
_Avoid_: private endpoint, scraped session

**Unofficial Cursor Proxy**:
A third-party or local bridge that adapts a Cursor surface into another protocol such as OpenAI-compatible chat completions.
_Avoid_: official Cursor API

**Safe Enough Proxy**:
An unofficial proxy acceptable for experimentation when it stays local/private, does not scrape browser cookies, does not bypass limits, and can be inspected before use.
_Avoid_: guaranteed safe, endorsed integration

**CLI Agent Proxy**:
A proxy that turns chat-completion requests into prompts for the Cursor Agent Runtime, instead of exposing raw model events.
_Avoid_: raw model provider, tool-call passthrough

**Direct Pi Cursor Provider**:
A Pi extension provider that directly spawns Cursor CLI for text generation instead of running a separate OpenAI-compatible HTTP proxy.
_Avoid_: external proxy server

**Agent Mode Cursor Invocation**:
A Cursor CLI invocation configured to Cursor's `agent` mode for stronger agentic behavior, while Pi still rejects Cursor-side permission requests and owns all tool execution.
_Avoid_: yolo mode, Cursor-side tool execution, unreviewed Cursor workspace mutation

**Cursor ACP Bridge**:
A direct integration that drives `agent acp` over JSON-RPC stdio and consumes Cursor session updates instead of parsing human-oriented CLI output.
_Avoid_: raw model provider, OpenAI-compatible proxy

**Persistent Cursor Session**:
A Cursor ACP session kept alive across Pi turns for one Pi conversation.
_Avoid_: per-call disposable Cursor session

**Pi-session-scoped Cursor Session**:
A Persistent Cursor Session whose lifecycle is keyed to one Pi session file, so forks/resumes/new sessions do not share Cursor state by accident.
_Avoid_: process-global Cursor session, manual reset state

**Hybrid Cursor Context Sync**:
A context strategy where the bridge sends incremental prompts during normal operation, but can send a compact Pi state recap after compaction, resume, or recovery.
_Avoid_: always-full transcript, always-incremental with no recovery

**Lazy Cursor Model Discovery**:
A provider strategy that registers a curated static model list during Pi startup, then discovers account-available Cursor model IDs dynamically after first provider use.
_Avoid_: startup-time CLI discovery, static-only model catalog

**Cursor Auth Resolution**:
An authentication strategy where the provider forwards `CURSOR_API_KEY` to Cursor ACP when present, otherwise relies on Cursor CLI's existing `agent login` state.
_Avoid_: Pi-only credential store requirement

**Isolated Cursor Workspace**:
A Cursor ACP session cwd policy that defaults to an empty temporary directory, with an explicit configuration escape hatch for using the Pi project cwd later.
_Avoid_: implicit repo access

**Cursor Permission Rejection**:
The bridge policy of rejecting every Cursor ACP `session/request_permission` request so Cursor does not execute its own tools.
_Avoid_: Cursor-side tool execution

**Text-only ACP Provider**:
A Cursor ACP provider mode that streams Cursor assistant text into Pi but does not produce Pi-native tool calls.
_Avoid_: full Pi tool integration

**Pi Tool-call Emulation**:
A custom bridge behavior where Cursor is instructed to emit fenced JSON tool-call directives, and the Pi provider parses that text into Pi-native tool-call events.
_Avoid_: native Cursor tool passthrough

**Pi Tool-call Directive**:
A fenced `pi-tool-call` JSON block containing either one Pi tool call object (`name` plus `arguments`) or a JSON array of those call objects for batch requests.
_Avoid_: XML tool tags, bare JSON

**Pi Tool-result Block**:
A fenced `pi-tool-result` JSON block containing the tool name, arguments, success state, and content returned by Pi.
_Avoid_: ad-hoc prose result

**Active Pi Skill Context**:
Explicit `<skill ...>` blocks invoked in Pi, plus SKILL.md files read through Pi tools, that the Cursor bridge retains and replays across incremental context syncs so skill instructions remain active.
_Avoid_: dropping invoked/read skills after the first turn, eager-loading every skill file by default

**Tool-call-only Turn**:
An assistant response that contains one or more Pi Tool-call Directives and no surrounding prose. It is bridge protocol for Pi, not user-facing narration.
_Avoid_: mixed prose and tool directive

**Mixed Tool-call Violation**:
A Cursor response that combines normal prose with one or more Pi Tool-call Directives. The bridge may ask Cursor to reformat once, but must not directly execute tools from the mixed response.
_Avoid_: lenient parsing

## Relationships

- The **Pi Harness** is the preferred tool-executing runtime for this project.
- **Cursor Subscription Model Supply** is most valuable when exposed as a **Raw Model Provider** to the **Pi Harness**.
- The **Cursor Agent Runtime** is an acceptable fallback only if raw model access is not feasible, Cursor does not execute tools, and the trade-offs are explicit.
- An **Unofficial Cursor Proxy** is acceptable when it qualifies as a **Safe Enough Proxy**; official Cursor surfaces are preferred but not mandatory as a hard rule.
- A **CLI Agent Proxy** can be account-risk-tolerable while still failing the preferred **Pi Harness** tool-ownership goal.
- The prototype should be a **Direct Pi Cursor Provider**, not an external local HTTP proxy.
- The prototype should use **Agent Mode Cursor Invocation** for better agentic behavior, while **Cursor Permission Rejection** keeps Pi as the only tool executor.
- **Cursor ACP Bridge** is preferred over parsing `agent -p` output when building the direct fallback, because ACP is the documented custom-client protocol.
- The prototype must use **Cursor Permission Rejection** for all Cursor ACP permission requests.
- The prototype should use a **Persistent Cursor Session** per Pi conversation.
- The persistence scope should be a **Pi-session-scoped Cursor Session**.
- Provider calls should use **Hybrid Cursor Context Sync**.
- **Active Pi Skill Context** should be replayed during incremental syncs so explicitly invoked or previously read skills are not lost.
- Model registration should use **Lazy Cursor Model Discovery** so Pi startup does not invoke the Cursor CLI.
- Authentication should use **Cursor Auth Resolution**.
- Cursor ACP sessions should default to an **Isolated Cursor Workspace**.
- The first **Cursor ACP Bridge** prototype should target **Pi Tool-call Emulation**, not text-only mode.
- **Pi Tool-call Emulation** is custom and brittle; it is not the same as a raw model provider emitting native tool calls.
- The **Pi Tool-call Directive** format should be a fenced JSON block: ` ```pi-tool-call {"name":"read","arguments":{"path":"..."}} ``` ` for one call, or a JSON array of those objects for a batch.
- Pi should send tool results back to Cursor as **Pi Tool-result Blocks**.
- When Cursor wants Pi to execute tools, it must use a **Tool-call-only Turn** so the provider can suppress directive text and emit native Pi tool calls without user-facing narration.
- Multiple **Pi Tool-call Directives** in one **Tool-call-only Turn** are allowed.
- A **Mixed Tool-call Violation** must not be silently parsed or treated as normal text; the provider may perform one explicit reformat retry, and only execute tools if the repaired response is a valid **Tool-call-only Turn**.
- Cursor must not narrate bridge/protocol activity to the user; final answers should report outcomes without mentioning hidden `pi-tool-call`/`pi-tool-result` blocks unless the user asks about the provider internals.

## Example dialogue

> **Dev:** "Can we use the Cursor SDK for model access?"
> **Domain expert:** "Only if it behaves like a **Raw Model Provider**. If it runs the **Cursor Agent Runtime**, Pi loses control of tool execution."
>
> **Dev:** "Should the prototype run an OpenAI-compatible proxy server?"
> **Domain expert:** "No — start with a **Direct Pi Cursor Provider** so safety defaults stay inside Pi."
>
> **Dev:** "Which Cursor mode should generate text?"
> **Domain expert:** "Use **Agent Mode Cursor Invocation**, but keep **Cursor Permission Rejection** enabled so Cursor cannot execute its own tools."
>
> **Dev:** "Should we parse `agent -p` or use ACP?"
> **Domain expert:** "Use a **Cursor ACP Bridge** first; it is the documented protocol for custom clients."
>
> **Dev:** "Can Cursor execute its own tools if it asks permission?"
> **Domain expert:** "No — use **Cursor Permission Rejection** so only Pi executes tools."
>
> **Dev:** "Should Cursor ACP state persist across Pi turns?"
> **Domain expert:** "Yes — use a **Persistent Cursor Session** for each Pi conversation."
>
> **Dev:** "How should Cursor ACP state behave across Pi forks/resumes/new sessions?"
> **Domain expert:** "Use a **Pi-session-scoped Cursor Session** so state is isolated by Pi session file."
>
> **Dev:** "Should we send full Pi context or only increments?"
> **Domain expert:** "Use **Hybrid Cursor Context Sync**: incremental during normal turns, recap for compaction/resume/recovery."
>
> **Dev:** "Should models be hard-coded?"
> **Domain expert:** "Use **Lazy Cursor Model Discovery** so Cursor's changing model catalog is discovered when possible without slowing Pi startup."
>
> **Dev:** "How should Cursor authentication work?"
> **Domain expert:** "Use **Cursor Auth Resolution**: prefer `CURSOR_API_KEY` when present, otherwise rely on `agent login`."
>
> **Dev:** "What workspace should Cursor ACP see?"
> **Domain expert:** "Use an **Isolated Cursor Workspace** by default so repo access happens through Pi tools."
>
> **Dev:** "Will Pi tools work automatically through ACP?"
> **Domain expert:** "No — a **Text-only ACP Provider** will not produce Pi tool calls. Start with **Pi Tool-call Emulation** so Pi can remain the executor."
>
> **Dev:** "What should Cursor emit when it wants Pi to use a tool?"
> **Domain expert:** "Emit a **Pi Tool-call Directive** fenced JSON block so the provider can convert it into a Pi-native tool call. For batch calls, the fence may contain a JSON array of call objects."
>
> **Dev:** "How should Pi send tool results back to Cursor?"
> **Domain expert:** "Use **Pi Tool-result Blocks** so Cursor receives structured continuation context."
>
> **Dev:** "Can Cursor include prose around the directive?"
> **Domain expert:** "No — tool requests must be **Tool-call-only Turns**."
>
> **Dev:** "Can Cursor request multiple Pi tools at once?"
> **Domain expert:** "Yes — one **Tool-call-only Turn** may contain multiple **Pi Tool-call Directives**."
>
> **Dev:** "What if Cursor includes prose around a tool directive?"
> **Domain expert:** "That is a **Mixed Tool-call Violation**. Do not execute the mixed response directly; ask Cursor to reformat once, then fail if it still violates the protocol."

## Flagged ambiguities

- "Cursor SDK path" can mean either using Cursor's official agent SDK or extracting raw model access through Cursor. Resolved: official SDK means **Cursor Agent Runtime**, not **Raw Model Provider**.
- "Use Pi tools" is a preference, not an absolute constraint. Resolved: ideal fallback is Cursor-managed model/session state with **Pi Harness** as the only tool executor.
- "Proxy route" can mean either an **Unofficial Cursor Proxy** over a **Supported Cursor Surface** or a private endpoint adapter. Resolved: treat these as separate risk categories.
- "Safe enough" does not mean risk-free. Resolved: acceptable for local experimentation if implementation review shows no credential scraping, limit bypass, or resale behavior.
- "OpenAI-compatible proxy" can still be a **CLI Agent Proxy**. Resolved: compatibility at the HTTP shape does not imply **Raw Model Provider** behavior.
