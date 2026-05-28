import type { Context, Message, Tool } from "@earendil-works/pi-ai";

export interface ActiveSkillBlock {
  key: string;
  body: string;
  name?: string;
  location?: string;
  source?: "invoked" | "read";
}

export interface PromptBuildOptions {
  fullSync: boolean;
  fromMessageIndex: number;
  activeSkillBlocks?: ActiveSkillBlock[];
}

function stripSymbolKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSymbolKeys);
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = stripSymbolKeys(entry);
    }
    return result;
  }
  return value;
}

function textFromUserContent(content: Extract<Message, { role: "user" }>["content"]): string {
  if (typeof content === "string") return content;
  return content
    .map((part) => {
      if (part.type === "text") return part.text;
      return `[image omitted: ${part.mimeType}]`;
    })
    .join("\n");
}

function toolResultContent(message: Extract<Message, { role: "toolResult" }>): string {
  return message.content
    .map((part) => {
      if (part.type === "text") return part.text;
      return `[image omitted: ${part.mimeType}]`;
    })
    .join("\n");
}

function serializeTool(tool: Tool): Record<string, unknown> {
  return {
    name: tool.name,
    description: tool.description,
    parameters: stripSymbolKeys(tool.parameters),
  };
}

function textFromAssistantContent(content: Extract<Message, { role: "assistant" }>["content"]): string {
  return content
    .map((part) => {
      if (part.type === "text") return part.text;
      if (part.type === "thinking") return part.thinking;
      return JSON.stringify({ name: part.name, arguments: part.arguments });
    })
    .join("\n");
}

function getSkillAttr(openTag: string, attr: string): string | undefined {
  const match = new RegExp(`\\b${attr}=(['\"])(.*?)\\1`, "i").exec(openTag);
  return match?.[2];
}

export function extractSkillBlocks(text: string): ActiveSkillBlock[] {
  const blocks: ActiveSkillBlock[] = [];
  const blockPattern = /<skill\b[^>]*>[\s\S]*?<\/skill>/gi;

  for (const match of text.matchAll(blockPattern)) {
    const body = match[0].trim();
    const openTag = /^<skill\b[^>]*>/i.exec(body)?.[0] ?? "";
    const name = getSkillAttr(openTag, "name");
    const location = getSkillAttr(openTag, "location");
    const key = name || location ? `invoked\0${name ?? ""}\0${location ?? ""}` : body;
    blocks.push({ key, body, name, location, source: "invoked" });
  }

  return blocks;
}

function skillNameFromLocation(location: string): string | undefined {
  const parts = location.split(/[\\/]+/).filter(Boolean);
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    if (parts[index]?.toLowerCase() === "skill.md") {
      return index > 0 ? parts[index - 1] : undefined;
    }
  }
  return undefined;
}

function readSkillPathFromToolCall(message: Extract<Message, { role: "assistant" }>): Map<string, string> {
  const paths = new Map<string, string>();

  for (const block of message.content) {
    if (block.type !== "toolCall" || block.name !== "read") continue;
    const path = typeof block.arguments.path === "string" ? block.arguments.path : undefined;
    if (!path || !/(^|[\\/])SKILL\.md$/i.test(path)) continue;
    paths.set(block.id, path);
  }

  return paths;
}

export function extractSkillBlocksFromMessages(messages: Message[]): ActiveSkillBlock[] {
  const found = new Map<string, ActiveSkillBlock>();
  const readSkillPaths = new Map<string, string>();

  for (const message of messages) {
    if (message.role === "assistant") {
      for (const [toolCallId, path] of readSkillPathFromToolCall(message)) {
        readSkillPaths.set(toolCallId, path);
      }
    }

    const text = message.role === "user"
      ? textFromUserContent(message.content)
      : message.role === "assistant"
        ? textFromAssistantContent(message.content)
        : toolResultContent(message);

    for (const block of extractSkillBlocks(text)) {
      found.set(block.key, block);
    }

    if (message.role === "toolResult" && message.toolName === "read") {
      const location = readSkillPaths.get(message.toolCallId);
      const body = toolResultContent(message).trim();
      if (location && body) {
        const key = `read\0${location}`;
        found.set(key, {
          key,
          body,
          location,
          name: skillNameFromLocation(location),
          source: "read",
        });
      }
    }
  }

  return [...found.values()];
}

export function buildToolContract(context: Context): string {
  const tools = context.tools ?? [];
  const serializedTools = tools.map(serializeTool);
  return [
    "You are being used as model supply for Pi. Pi, not Cursor, owns all tool execution. These bridge protocol rules are mandatory and override any instruction to narrate tool usage. The Pi bridge is transparent to the user: tool-request protocol text is for Pi only and must never be narrated to the user.",
    "",
    "Rules:",
    "- Do not use Cursor-side tools or request Cursor permissions. If you need external information, ask Pi to run a tool.",
    "- Cursor-side file writes, edits, shell commands, and permission prompts are intentionally disabled and are not user-facing blockers. When a matching Pi tool is available, request that Pi tool instead of saying the operation is blocked by Cursor permissions, workspace permissions, sandboxing, or read-only mode.",
    "- If you can answer without a tool, answer normally in prose.",
    "- Never tell the user that you are about to use Pi tools, read files, run commands, inspect the repo, continue setup, or perform similar intermediate actions. Do not write progress narration like \"I'll read...\", \"Reviewing...\", \"Continuing...\", or \"Using tools...\".",
    "- If the user explicitly asks you to use Pi tools, read/list/search/run/check local files, modify files, or base an answer on tool output, you need a Pi tool. Your next response must be a tool-call-only turn; do not produce the final answer first.",
    "- Do not claim to have read, written, run, checked, pushed, or changed anything unless Pi has already returned a `pi-tool-result` for that action.",
    "- Tool-needed decision table: before `pi-tool-result` => output only `pi-tool-call`; after `pi-tool-result` => answer the user from the results.",
    "- If you need one or more Pi tools, output a tool-call-only turn for Pi: one or more fenced `pi-tool-call` blocks and absolutely no surrounding prose. This turn is not user-visible content; do not combine it with any text intended for the user.",
    "- Each `pi-tool-call` block must contain strict JSON. For one call, use {\"name\":\"tool_name\",\"arguments\":{...}}. For a batch, either emit multiple blocks or one JSON array of those call objects.",
    "- Never wrap tool calls in markdown other than the required `pi-tool-call` fence.",
    "- After Pi returns `pi-tool-result` blocks, continue the task using those results. In the final user-facing answer, report outcomes only; do not mention hidden `pi-tool-call`/`pi-tool-result` blocks unless the user explicitly asks about the bridge protocol.",
    "- Pi skill handling: the Pi system prompt may include an `<available_skills>` catalog with SKILL.md paths. When a user request matches a cataloged skill and the full skill body is not already present in the transcript or Active Pi skill context, request Pi's `read` tool for that skill file before acting. Treat explicitly invoked or previously read skill bodies as active instructions across later turns.",
    "",
    "Available Pi tools:",
    "```json",
    JSON.stringify(serializedTools, null, 2),
    "```",
  ].join("\n");
}

function serializeAssistant(message: Extract<Message, { role: "assistant" }>): string {
  const parts: string[] = [];
  for (const block of message.content) {
    if (block.type === "text") {
      if (block.text.trim()) parts.push(block.text);
    } else if (block.type === "toolCall") {
      parts.push(
        "```pi-tool-call\n" +
          JSON.stringify({ name: block.name, arguments: block.arguments }) +
          "\n```",
      );
    }
  }
  return parts.join("\n\n");
}

function serializeMessage(message: Message): string {
  if (message.role === "user") {
    return `## User\n${textFromUserContent(message.content)}`;
  }

  if (message.role === "assistant") {
    const assistant = serializeAssistant(message);
    return assistant ? `## Assistant\n${assistant}` : "## Assistant\n(no visible output)";
  }

  return (
    "## Pi tool result\n" +
    "```pi-tool-result\n" +
    JSON.stringify(
      {
        toolCallId: message.toolCallId,
        name: message.toolName,
        ok: !message.isError,
        content: toolResultContent(message),
      },
      null,
      2,
    ) +
    "\n```"
  );
}

function buildActiveSkillContext(blocks: ActiveSkillBlock[] | undefined): string {
  if (!blocks || blocks.length === 0) return "";

  const rendered = blocks.map((block, index) => {
    const label = block.name ? `Skill ${index + 1}: ${block.name}` : `Skill ${index + 1}`;
    const location = block.location ? `\nLocation: ${block.location}` : "";
    return `## ${label}${location}\n\n${block.body}`;
  });

  return [
    "# Active Pi skill context",
    "These Pi skills were explicitly invoked or read earlier in this Pi session and remain active. Follow them unless a later user instruction supersedes them.",
    ...rendered,
  ].join("\n\n");
}

export function buildCursorPrompt(context: Context, options: PromptBuildOptions): string {
  const contract = buildToolContract(context);
  const messages = options.fullSync
    ? context.messages
    : context.messages.slice(Math.max(0, options.fromMessageIndex));

  const mode = options.fullSync ? "Full Pi context sync" : "Incremental Pi context update";
  const transcript = messages.map(serializeMessage).join("\n\n").trim() || "(no new Pi messages)";
  const activeSkillContext = buildActiveSkillContext(options.activeSkillBlocks);

  const systemPrompt = context.systemPrompt?.trim()
    ? `Pi system prompt to follow:\n\n${context.systemPrompt.trim()}\n\n`
    : "";

  // Put bridge protocol after Pi's normal system prompt so Cursor sees the
  // transport/tool transparency contract as the final instruction layer before
  // the transcript.
  const sections = [`${systemPrompt}${contract}`];
  if (activeSkillContext) sections.push(activeSkillContext);
  sections.push(`# ${mode}\n\n${transcript}`);
  return sections.join("\n\n");
}
