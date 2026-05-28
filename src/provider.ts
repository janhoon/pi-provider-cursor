import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type ToolCall,
  type Usage,
} from "@earendil-works/pi-ai";
import { CursorAcpClient } from "./acp-client.js";
import {
  buildCursorPrompt,
  extractSkillBlocksFromMessages,
  type ActiveSkillBlock,
} from "./prompt.js";
import { parsePiToolCalls, toToolCall, type ParsePiToolCallsResult } from "./tool-directives.js";

interface CursorSessionState {
  client: CursorAcpClient;
  lastSyncedMessageCount: number;
  modelId: string;
  activeSkillBlocks: Map<string, ActiveSkillBlock>;
}

const sessions = new Map<string, CursorSessionState>();

function createUsage(inputText: string, outputText: string): Usage {
  const input = Math.ceil(inputText.length / 4);
  const output = Math.ceil(outputText.length / 4);
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function createOutput(model: Model<Api>, usage?: Usage): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: usage ?? createUsage("", ""),
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

function sessionKey(options?: SimpleStreamOptions): string {
  return options?.sessionId ?? "default";
}

function getState(model: Model<Api>, options?: SimpleStreamOptions): CursorSessionState {
  const key = sessionKey(options);
  const existing = sessions.get(key);
  if (existing) return existing;

  const state: CursorSessionState = {
    client: new CursorAcpClient({ apiKey: options?.apiKey, modelId: model.id }),
    lastSyncedMessageCount: 0,
    modelId: model.id,
    activeSkillBlocks: new Map(),
  };
  sessions.set(key, state);
  return state;
}

function snapshotMessage(message: AssistantMessage): AssistantMessage {
  return {
    ...message,
    usage: { ...message.usage, cost: { ...message.usage.cost } },
    content: message.content.map((block) => {
      if (block.type === "text") return { ...block };
      if (block.type === "thinking") return { ...block };
      return { ...block, arguments: { ...block.arguments } };
    }),
  };
}

function emitText(stream: AssistantMessageEventStream, output: AssistantMessage, text: string): void {
  output.content.push({ type: "text", text: "" });
  const contentIndex = output.content.length - 1;
  stream.push({ type: "text_start", contentIndex, partial: snapshotMessage(output) });
  const block = output.content[contentIndex];
  if (block?.type === "text") block.text = text;
  if (text.length > 0) stream.push({ type: "text_delta", contentIndex, delta: text, partial: snapshotMessage(output) });
  stream.push({ type: "text_end", contentIndex, content: text, partial: snapshotMessage(output) });
}

function emitToolCalls(stream: AssistantMessageEventStream, output: AssistantMessage, calls: ToolCall[]): void {
  calls.forEach((call) => {
    const scratch: ToolCall = { ...call, arguments: {} };
    output.content.push(scratch);
    const contentIndex = output.content.length - 1;
    stream.push({ type: "toolcall_start", contentIndex, partial: snapshotMessage(output) });

    const argsJson = JSON.stringify(call.arguments);
    scratch.arguments = call.arguments;
    stream.push({ type: "toolcall_delta", contentIndex, delta: argsJson, partial: snapshotMessage(output) });
    stream.push({
      type: "toolcall_end",
      contentIndex,
      toolCall: { ...scratch, arguments: { ...scratch.arguments } },
      partial: snapshotMessage(output),
    });
  });
}

function excerpt(text: string, maxLength = 1200): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}\n... [truncated ${text.length - maxLength} chars]`;
}

function buildToolCallRepairPrompt(violation: string, rawText: string): string {
  return `Your previous response violated Pi's hidden bridge protocol. Tool-request protocol text is for Pi only and is not user-visible content.\n\nViolation: ${violation}\n\nRepair instructions:\n- If you intended to request Pi tools, re-emit the same intended tool request now as a tool-call-only turn.\n- Output only fenced \`\`\`pi-tool-call JSON blocks, or one \`\`\`pi-tool-call block containing a JSON array of call objects.\n- Do not include apologies, explanations, markdown headings, bullets, progress narration, or user-facing prose around the tool-call fence(s).\n- If you did not intend to request Pi tools, answer normally without any \`\`\`pi-tool-call fence, and do not claim to have read, written, run, checked, pushed, or changed anything unless Pi has returned a \`\`\`pi-tool-result.\n\nPrevious invalid response:\n\`\`\`text\n${excerpt(rawText, 8000)}\n\`\`\``;
}

function buildCursorToolBlockedRepairPrompt(rawText: string, permissionDenials: number): string {
  const permissionNote = permissionDenials > 0
    ? `Cursor requested native tool permission ${permissionDenials} time(s), and Pi rejected it because Cursor-side tools are disabled by design.`
    : "Your previous response treated Cursor-side tool/workspace permissions as a blocker.";

  return `${permissionNote}\n\nIn this bridge, Cursor-side tools, writes, edits, shell commands, and permission prompts are not the execution path. Pi owns tool execution. If the user's task requires reading, writing, editing, running commands, inspecting files, or checking repository state, use the available Pi tools from the previous prompt.\n\nRepair instructions:\n- Do not tell the user that writes, edits, commands, tools, permissions, workspace access, sandboxing, or read-only mode are blocked if a matching Pi tool is available.\n- If the intended action requires a Pi tool, re-emit the intended action now as a tool-call-only turn.\n- Output only fenced \`\`\`pi-tool-call JSON blocks, or one \`\`\`pi-tool-call block containing a JSON array of call objects.\n- Do not include apologies, explanations, markdown headings, bullets, progress narration, or user-facing prose around the tool-call fence(s).\n- If no Pi tool is needed, answer normally, but do not claim to have read, written, run, checked, pushed, or changed anything unless Pi has returned a \`\`\`pi-tool-result.\n\nPrevious response:\n\`\`\`text\n${excerpt(rawText, 8000)}\n\`\`\``;
}

function shouldRepairBlockedToolResponse(
  rawText: string,
  permissionDenials: number,
  allowedTools: Set<string>,
): boolean {
  const toolAvailable = ["read", "bash", "edit", "write"].some((tool) => allowedTools.has(tool));
  if (!toolAvailable) return false;
  if (permissionDenials > 0) return true;

  const blocked = /\b(permission|permissions|blocked|denied|not allowed|read-only|readonly|sandbox|can't|cannot|unable)\b/i.test(rawText);
  const toolAction = /\b(write|writes|edit|edits|modify|create|delete|file|files|command|commands|tool|tools|read|inspect|repo|repository|workspace)\b/i.test(rawText);
  return blocked && toolAction;
}

async function promptAndParseToolCalls(
  state: CursorSessionState,
  promptText: string,
  allowedTools: Set<string>,
  signal?: AbortSignal,
): Promise<{ rawText: string; parsed: ParsePiToolCallsResult; promptText: string }> {
  const first = await state.client.prompt(promptText, signal);
  const rawText = first.text.trim();
  const parsed = parsePiToolCalls(rawText, allowedTools);

  if (!parsed.violation || !parsed.hasDirectives) {
    if (!parsed.hasDirectives && shouldRepairBlockedToolResponse(rawText, first.permissionDenials, allowedTools)) {
      const repairPrompt = buildCursorToolBlockedRepairPrompt(rawText, first.permissionDenials);
      const repair = await state.client.prompt(repairPrompt, signal);
      const repairedRawText = repair.text.trim();
      const repairedParsed = parsePiToolCalls(repairedRawText, allowedTools);
      return {
        rawText: repairedRawText,
        parsed: repairedParsed.violation
          ? {
              ...repairedParsed,
              violation: `${repairedParsed.violation}\n\nCursor first blocked-tool response excerpt:\n${excerpt(rawText)}\n\nCursor repair response excerpt:\n${excerpt(repairedRawText)}`,
            }
          : repairedParsed,
        promptText: `${promptText}\n\n${repairPrompt}`,
      };
    }

    return { rawText, parsed, promptText };
  }

  const repairPrompt = buildToolCallRepairPrompt(parsed.violation, rawText);
  const repair = await state.client.prompt(repairPrompt, signal);
  const repairedRawText = repair.text.trim();
  const repairedParsed = parsePiToolCalls(repairedRawText, allowedTools);

  if (repairedParsed.violation) {
    return {
      rawText: repairedRawText,
      parsed: {
        ...repairedParsed,
        violation: `${repairedParsed.violation}\n\nCursor first invalid response excerpt:\n${excerpt(rawText)}\n\nCursor repair response excerpt:\n${excerpt(repairedRawText)}`,
      },
      promptText: `${promptText}\n\n${repairPrompt}`,
    };
  }

  return { rawText: repairedRawText, parsed: repairedParsed, promptText: `${promptText}\n\n${repairPrompt}` };
}

export function streamCursorAcp(
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();

  (async () => {
    let promptText = "";
    const output = createOutput(model);

    try {
      const state = getState(model, options);
      if (state.modelId !== model.id) {
        await state.client.setModel(model.id);
        state.modelId = model.id;
      }

      const allContextSkillBlocks = extractSkillBlocksFromMessages(context.messages);
      for (const block of allContextSkillBlocks) state.activeSkillBlocks.set(block.key, block);

      const tentativeFullSync = state.lastSyncedMessageCount === 0 || context.messages.length < state.lastSyncedMessageCount;
      const tentativeFromMessageIndex = tentativeFullSync ? 0 : state.lastSyncedMessageCount;
      const newSkillBlocks = extractSkillBlocksFromMessages(context.messages.slice(tentativeFromMessageIndex));
      const fullSync = tentativeFullSync || newSkillBlocks.length > 0;
      const fromMessageIndex = fullSync ? 0 : state.lastSyncedMessageCount;
      const activeSkillBlocks = fullSync && allContextSkillBlocks.length > 0
        ? []
        : [...state.activeSkillBlocks.values()];
      promptText = buildCursorPrompt(context, { fullSync, fromMessageIndex, activeSkillBlocks });

      stream.push({ type: "start", partial: snapshotMessage(output) });

      const allowedTools = new Set((context.tools ?? []).map((tool) => tool.name));
      const parsedResult = await promptAndParseToolCalls(state, promptText, allowedTools, options?.signal);
      promptText = parsedResult.promptText;
      const rawText = parsedResult.rawText;
      const parsed = parsedResult.parsed;
      output.usage = createUsage(promptText, rawText);

      if (parsed.violation) {
        throw new Error(parsed.violation);
      }

      if (parsed.hasDirectives) {
        const toolCalls = parsed.calls.map(toToolCall);
        emitToolCalls(stream, output, toolCalls);
        output.stopReason = "toolUse";
        stream.push({ type: "done", reason: "toolUse", message: output });
      } else {
        emitText(stream, output, rawText);
        output.stopReason = "stop";
        stream.push({ type: "done", reason: "stop", message: output });
      }

      // The response just emitted will become one assistant message in Pi's context.
      state.lastSyncedMessageCount = context.messages.length + 1;
      stream.end();
    } catch (error) {
      output.stopReason = options?.signal?.aborted ? "aborted" : "error";
      output.errorMessage = error instanceof Error ? error.message : String(error);
      output.usage = createUsage(promptText, "");
      stream.push({ type: "error", reason: output.stopReason, error: output });
      stream.end();
    }
  })();

  return stream;
}

export async function disposeCursorSessions(): Promise<void> {
  const all = [...sessions.values()].map((state) => state.client.dispose());
  sessions.clear();
  await Promise.allSettled(all);
}
