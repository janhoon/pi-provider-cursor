import type { ToolCall } from "@earendil-works/pi-ai";

export interface ParsedPiToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ParsePiToolCallsResult {
  calls: ParsedPiToolCall[];
  hasDirectives: boolean;
  violation?: string;
}

// Match only Markdown fences whose opening/closing markers are on their own lines.
// Tool arguments often contain Markdown text with escaped code fences (for example
// README content: "```bash"). A loose /```/ terminator treats those embedded
// fences as the end of the pi-tool-call block and misreports the response as
// mixed prose. Anchoring the fence markers to full lines follows Markdown's
// fenced-code rules and keeps JSON string content intact.
const TOOL_CALL_FENCE_RE = /^[ \t]*```pi-tool-call[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/gm;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePiToolCall(
  value: unknown,
  location: string,
  allowedToolNames?: Set<string>,
): ParsedPiToolCall | string {
  if (!isRecord(value)) {
    return `${location} must be a JSON object.`;
  }
  if (typeof value.name !== "string" || value.name.trim().length === 0) {
    return `${location}.name must be a non-empty string.`;
  }

  const rawArguments = value.arguments ?? value.args;
  if (!isRecord(rawArguments)) {
    return `${location}.arguments must be a JSON object.`;
  }

  const name = value.name.trim();
  if (allowedToolNames && !allowedToolNames.has(name)) {
    return `Unknown Pi tool requested by Cursor: ${name}`;
  }

  return { name, arguments: rawArguments };
}

function expandPiToolCallPayload(parsed: unknown): unknown[] | string {
  if (Array.isArray(parsed)) return parsed;

  if (isRecord(parsed)) {
    if (Array.isArray(parsed.calls)) return parsed.calls;
    if (Array.isArray(parsed.toolCalls)) return parsed.toolCalls;
    return [parsed];
  }

  return "pi-tool-call must be a JSON object, a JSON array of call objects, or an object with a calls array.";
}

export function parsePiToolCalls(text: string, allowedToolNames?: Set<string>): ParsePiToolCallsResult {
  const calls: ParsedPiToolCall[] = [];
  const matches = [...text.matchAll(TOOL_CALL_FENCE_RE)];

  if (matches.length === 0) {
    return { calls, hasDirectives: false };
  }

  const remainder = text.replace(TOOL_CALL_FENCE_RE, "").trim();
  if (remainder.length > 0) {
    return {
      calls,
      hasDirectives: true,
      violation: "Cursor returned mixed prose and pi-tool-call directives. Tool-call turns must contain only fenced pi-tool-call JSON blocks.",
    };
  }

  for (const match of matches) {
    const rawJson = match[1]?.trim() ?? "";
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch (error) {
      return {
        calls,
        hasDirectives: true,
        violation: `Invalid pi-tool-call JSON: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    const expanded = expandPiToolCallPayload(parsed);
    if (typeof expanded === "string") {
      return { calls, hasDirectives: true, violation: expanded };
    }

    for (const [index, item] of expanded.entries()) {
      const normalized = normalizePiToolCall(item, `pi-tool-call[${index}]`, allowedToolNames);
      if (typeof normalized === "string") {
        return { calls, hasDirectives: true, violation: normalized };
      }
      calls.push(normalized);
    }
  }

  return { calls, hasDirectives: true };
}

export function makeToolCallId(index: number): string {
  const seed = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}_${index}`;
  return `call_${seed}`;
}

export function toToolCall(call: ParsedPiToolCall, index: number): ToolCall {
  return {
    type: "toolCall",
    id: makeToolCallId(index),
    name: call.name,
    arguments: call.arguments,
  };
}
