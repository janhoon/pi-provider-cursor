import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface AcpPromptResult {
  text: string;
  rawResult: unknown;
  permissionDenials: number;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface JsonRpcMessage {
  jsonrpc?: "2.0";
  id?: number | string;
  method?: string;
  params?: any;
  result?: unknown;
  error?: { message?: string; code?: number; data?: unknown };
}

export interface CursorAcpClientOptions {
  apiKey?: string;
  cwd?: string;
  modelId?: string;
}

const AUTH_SENTINELS = new Set(["", "CURSOR_API_KEY", "not-needed", "no-key", "null"]);
const DEFAULT_CURSOR_AGENT_COMMANDS = ["agent", "cursor-agent"];

let cachedCursorAgentCommand: string | undefined;

export function getCursorAgentCommandCandidates(): string[] {
  const configured = process.env.PI_CURSOR_AGENT_COMMAND?.trim();
  return configured ? [configured] : DEFAULT_CURSOR_AGENT_COMMANDS;
}

export function cacheCursorAgentCommand(command: string): void {
  cachedCursorAgentCommand = command;
}

function usableApiKey(apiKey: string | undefined): string | undefined {
  if (!apiKey) return undefined;
  const trimmed = apiKey.trim();
  return AUTH_SENTINELS.has(trimmed) ? undefined : trimmed;
}

function commandWorks(command: string): boolean {
  const result = spawnSync(command, ["--version"], { stdio: "ignore", timeout: 5000 });
  return !result.error && result.status === 0;
}

export function findCursorAgentCommand(): string {
  if (cachedCursorAgentCommand) return cachedCursorAgentCommand;

  const candidates = getCursorAgentCommandCandidates();
  for (const command of candidates) {
    if (commandWorks(command)) {
      cachedCursorAgentCommand = command;
      return command;
    }
  }

  cachedCursorAgentCommand = candidates[0] ?? "agent";
  return cachedCursorAgentCommand;
}

export class CursorAcpClient {
  private proc: ChildProcessWithoutNullStreams | undefined;
  private nextId = 1;
  private pending = new Map<number | string, PendingRequest>();
  private sessionId: string | undefined;
  private currentPromptText = "";
  private currentPermissionDenials = 0;
  private isolatedCwd: string | undefined;
  private initialized = false;
  private modelAliases = new Map<string, string>();

  constructor(private readonly options: CursorAcpClientOptions) {}

  async ensureStarted(): Promise<void> {
    if (this.initialized) return;

    const apiKey = usableApiKey(this.options.apiKey);
    const args = apiKey ? ["--api-key", apiKey, "acp"] : ["acp"];
    const command = findCursorAgentCommand();

    const cwd = this.options.cwd ?? (await this.createIsolatedCwd());
    const env = { ...process.env };
    if (apiKey) env.CURSOR_API_KEY = apiKey;

    this.proc = spawn(command, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.proc.once("error", (error) => {
      const installHint = (error as NodeJS.ErrnoException).code === "ENOENT"
        ? " Install it with: curl https://cursor.com/install -fsS | bash"
        : "";
      this.rejectAll(new Error(`Failed to start Cursor Agent CLI (${command} acp): ${error.message}.${installHint}`));
    });

    this.proc.once("exit", (code, signal) => {
      this.rejectAll(new Error(`Cursor ACP process exited unexpectedly (code=${code}, signal=${signal})`));
    });

    this.proc.stderr.on("data", (chunk) => {
      if (process.env.PI_CURSOR_DEBUG) {
        process.stderr.write(`[cursor-acp stderr] ${chunk.toString()}`);
      }
    });

    const rl = createInterface({ input: this.proc.stdout });
    rl.on("line", (line) => this.handleLine(line));

    const init = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "pi-provider-cursor", title: "Pi Cursor Provider", version: "0.1.0" },
    });

    if (this.requiresCursorLogin(init)) {
      await this.request("authenticate", { methodId: "cursor_login" });
    }

    const session = (await this.request("session/new", { cwd, mcpServers: [] })) as any;
    this.collectModelAliases(session);
    this.sessionId = String(session?.sessionId ?? "");
    if (!this.sessionId) throw new Error("Cursor ACP session/new did not return a sessionId.");

    await this.setModeAgent();
    if (this.options.modelId) {
      await this.applyModel(this.options.modelId);
    }

    this.initialized = true;
  }

  async prompt(promptText: string, signal?: AbortSignal): Promise<AcpPromptResult> {
    await this.ensureStarted();
    if (!this.sessionId) throw new Error("Cursor ACP session is not initialized.");

    this.currentPromptText = "";
    this.currentPermissionDenials = 0;

    let abortHandler: (() => void) | undefined;
    const abortPromise = new Promise<never>((_, reject) => {
      abortHandler = () => {
        this.cancel().catch(() => undefined);
        reject(new Error("Cursor ACP request aborted"));
      };
      signal?.addEventListener("abort", abortHandler, { once: true });
    });

    try {
      const promptPromise = this.request("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text: promptText }],
      });
      const rawResult = await Promise.race([promptPromise, abortPromise]);
      return { text: this.currentPromptText, rawResult, permissionDenials: this.currentPermissionDenials };
    } finally {
      if (abortHandler) signal?.removeEventListener("abort", abortHandler);
      this.currentPromptText = "";
      this.currentPermissionDenials = 0;
    }
  }

  async dispose(): Promise<void> {
    try {
      if (this.sessionId) {
        await this.request("session/close", { sessionId: this.sessionId }).catch(() => undefined);
      }
    } finally {
      this.proc?.kill("SIGTERM");
      this.proc = undefined;
      this.initialized = false;
      this.rejectAll(new Error("Cursor ACP client disposed"));
      if (this.isolatedCwd) {
        await rm(this.isolatedCwd, { recursive: true, force: true }).catch(() => undefined);
        this.isolatedCwd = undefined;
      }
    }
  }

  private async createIsolatedCwd(): Promise<string> {
    if (!this.isolatedCwd) {
      this.isolatedCwd = await mkdtemp(join(tmpdir(), "pi-cursor-acp-"));
    }
    return this.isolatedCwd;
  }

  private request(method: string, params?: unknown): Promise<unknown> {
    if (!this.proc?.stdin.writable) {
      return Promise.reject(new Error("Cursor ACP process is not running."));
    }

    const id = this.nextId++;
    const payload = { jsonrpc: "2.0", id, method, params };

    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc!.stdin.write(`${JSON.stringify(payload)}\n`, (error) => {
        if (error) {
          this.pending.delete(id);
          reject(error);
        }
      });
    });
  }

  private notify(method: string, params?: unknown): void {
    if (!this.proc?.stdin.writable) return;
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  private respond(id: number | string, result: unknown): void {
    if (!this.proc?.stdin.writable) return;
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(trimmed) as JsonRpcMessage;
    } catch {
      if (process.env.PI_CURSOR_DEBUG) process.stderr.write(`[cursor-acp raw] ${trimmed}\n`);
      return;
    }

    if (msg.id !== undefined && ("result" in msg || "error" in msg) && !msg.method) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      if (msg.error) {
        pending.reject(new Error(msg.error.message ?? `Cursor ACP error ${msg.error.code ?? "unknown"}`));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (msg.method === "session/update") {
      this.handleSessionUpdate(msg.params);
      return;
    }

    if (msg.method === "session/request_permission" && msg.id !== undefined) {
      this.currentPermissionDenials += 1;
      if (process.env.PI_CURSOR_DEBUG) {
        process.stderr.write(`[cursor-acp] rejected Cursor permission request: ${JSON.stringify(msg.params)}\n`);
      }
      this.respond(msg.id, { outcome: { outcome: "selected", optionId: this.rejectOptionId(msg.params) } });
      return;
    }

    if (msg.method === "cursor/ask_question" && msg.id !== undefined) {
      this.respond(msg.id, { outcome: { outcome: "skipped", reason: "Pi provider keeps Cursor tool/UI requests disabled." } });
      return;
    }

    if (msg.method === "cursor/create_plan" && msg.id !== undefined) {
      this.respond(msg.id, { outcome: { outcome: "rejected", reason: "Pi provider keeps Cursor plan approval disabled." } });
      return;
    }

    // Fire-and-forget Cursor extension notifications are intentionally ignored.
  }

  private handleSessionUpdate(params: any): void {
    const update = params?.update;
    if (!update || typeof update !== "object") return;

    if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
      this.currentPromptText += String(update.content.text ?? "");
    }
  }

  private rejectOptionId(params: any): string {
    const options = Array.isArray(params?.options) ? params.options : [];
    const reject = options.find((option: any) => option?.optionId === "reject-once")
      ?? options.find((option: any) => option?.kind === "reject_once")
      ?? options.find((option: any) => String(option?.optionId ?? "").includes("reject"));
    return String(reject?.optionId ?? "reject-once");
  }

  private requiresCursorLogin(init: unknown): boolean {
    const authMethods = (init as any)?.authMethods;
    return Array.isArray(authMethods) && authMethods.some((method) => method?.id === "cursor_login");
  }

  private async setModeAgent(): Promise<void> {
    if (!this.sessionId) return;
    try {
      await this.request("session/set_config_option", {
        sessionId: this.sessionId,
        configId: "mode",
        value: "agent",
      });
      return;
    } catch {
      // Older ACP variants may expose modes separately.
    }

    await this.request("session/set_mode", { sessionId: this.sessionId, modeId: "agent" }).catch(() => undefined);
  }

  async setModel(modelId: string): Promise<void> {
    await this.ensureStarted();
    await this.applyModel(modelId);
  }

  private async applyModel(modelId: string): Promise<void> {
    if (!this.sessionId) return;
    await this.request("session/set_config_option", {
      sessionId: this.sessionId,
      configId: "model",
      value: this.resolveModelValue(modelId),
    });
  }

  private collectModelAliases(session: any): void {
    this.modelAliases.clear();
    this.addModelAlias("default[]", "Auto");

    const availableModels = Array.isArray(session?.models?.availableModels)
      ? session.models.availableModels
      : [];
    for (const model of availableModels) {
      if (typeof model?.modelId === "string") this.addModelAlias(model.modelId, model.name);
    }

    const configOptions = Array.isArray(session?.configOptions) ? session.configOptions : [];
    const modelConfig = configOptions.find((option: any) => option?.id === "model");
    const options = Array.isArray(modelConfig?.options) ? modelConfig.options : [];
    for (const option of options) {
      if (typeof option?.value === "string") this.addModelAlias(option.value, option.name);
    }
  }

  private addModelAlias(value: string, name?: unknown): void {
    const add = (alias: string | undefined) => {
      if (!alias) return;
      this.modelAliases.set(this.normalizeModelAlias(alias), value);
    };

    add(value);
    const base = value.replace(/\[[^\]]*\]$/, "");
    add(base);

    if (value === "default[]") {
      add("auto");
      add("default");
    }
    if (/\bfast=true\b/.test(value)) add(`${base}-fast`);
    if (/\bfast=false\b/.test(value)) add(base);

    if (typeof name === "string") {
      add(name);
      add(name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""));
    }
  }

  private resolveModelValue(modelId: string): string {
    const normalized = this.normalizeModelAlias(modelId);
    const resolved = this.modelAliases.get(normalized);
    if (resolved) return resolved;

    const fast = /^(.*)-fast$/.exec(modelId);
    if (fast?.[1]) return `${fast[1]}[fast=true]`;
    return modelId;
  }

  private normalizeModelAlias(value: string): string {
    return value.trim().toLowerCase();
  }

  private async cancel(): Promise<void> {
    if (!this.sessionId) return;
    this.notify("session/cancel", { sessionId: this.sessionId });
  }
}
