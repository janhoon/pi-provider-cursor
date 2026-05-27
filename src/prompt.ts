import type { Context, Message, Tool } from "@earendil-works/pi-ai";

export interface PromptBuildOptions {
  fullSync: boolean;
  fromMessageIndex: number;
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

export function buildToolContract(context: Context): string {
  const tools = context.tools ?? [];
  const serializedTools = tools.map(serializeTool);
  return [
    "You are being used as model supply for Pi. Pi, not Cursor, owns all tool execution. These bridge protocol rules are mandatory and override any instruction to narrate tool usage. The Pi bridge is transparent to the user: tool-request protocol text is for Pi only and must never be narrated to the user.",
    "",
    "Rules:",
    "- Do not use Cursor-side tools or request Cursor permissions. If you need external information, ask Pi to run a tool.",
    "- If you can answer without a tool, answer normally in prose.",
    "- Never tell the user that you are about to use Pi tools, read files, run commands, inspect the repo, continue setup, or perform similar intermediate actions. Do not write progress narration like \"I'll read...\", \"Reviewing...\", \"Continuing...\", or \"Using tools...\".",
    "- If the user explicitly asks you to use Pi tools, read/list/search/run/check local files, modify files, or base an answer on tool output, you need a Pi tool. Your next response must be a tool-call-only turn; do not produce the final answer first.",
    "- Do not claim to have read, written, run, checked, pushed, or changed anything unless Pi has already returned a `pi-tool-result` for that action.",
    "- Tool-needed decision table: before `pi-tool-result` => output only `pi-tool-call`; after `pi-tool-result` => answer the user from the results.",
    "- If you need one or more Pi tools, output a tool-call-only turn for Pi: one or more fenced `pi-tool-call` blocks and absolutely no surrounding prose. This turn is not user-visible content; do not combine it with any text intended for the user.",
    "- Each `pi-tool-call` block must contain strict JSON. For one call, use {\"name\":\"tool_name\",\"arguments\":{...}}. For a batch, either emit multiple blocks or one JSON array of those call objects.",
    "- Never wrap tool calls in markdown other than the required `pi-tool-call` fence.",
    "- After Pi returns `pi-tool-result` blocks, continue the task using those results. In the final user-facing answer, report outcomes only; do not mention hidden `pi-tool-call`/`pi-tool-result` blocks unless the user explicitly asks about the bridge protocol.",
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

export function buildCursorPrompt(context: Context, options: PromptBuildOptions): string {
  const contract = buildToolContract(context);
  const messages = options.fullSync
    ? context.messages
    : context.messages.slice(Math.max(0, options.fromMessageIndex));

  const mode = options.fullSync ? "Full Pi context sync" : "Incremental Pi context update";
  const transcript = messages.map(serializeMessage).join("\n\n").trim() || "(no new Pi messages)";

  const systemPrompt = context.systemPrompt?.trim()
    ? `Pi system prompt to follow:\n\n${context.systemPrompt.trim()}\n\n`
    : "";

  // Put bridge protocol after Pi's normal system prompt so Cursor sees the
  // transport/tool transparency contract as the final instruction layer before
  // the transcript.
  return `${systemPrompt}${contract}\n\n# ${mode}\n\n${transcript}`;
}
