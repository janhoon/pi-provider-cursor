import { spawn } from "node:child_process";
import {
  cacheCursorAgentCommand,
  getCursorAgentCommandCandidates,
} from "./acp-client.js";

export interface CursorModelConfig {
  id: string;
  name: string;
}

export const STATIC_MODELS: CursorModelConfig[] = [
  { id: "auto", name: "Cursor Auto" },
  { id: "composer-2.5", name: "Composer 2.5" },
  { id: "composer-2.5-fast", name: "Composer 2.5 Fast" },
  { id: "gpt-5.3-codex", name: "GPT-5.3 Codex" },
  { id: "gpt-5.3-codex-fast", name: "GPT-5.3 Codex Fast" },
  { id: "gpt-5.2", name: "GPT-5.2" },
  { id: "gpt-5.2-codex", name: "GPT-5.2 Codex" },
  { id: "sonnet-4.5-thinking", name: "Claude Sonnet 4.5 Thinking" },
  { id: "opus-4.6-thinking", name: "Claude Opus 4.6 Thinking" },
  { id: "opus-4.5-thinking", name: "Claude Opus 4.5 Thinking" },
  { id: "gemini-3-pro", name: "Gemini 3 Pro" },
  { id: "gemini-3-flash", name: "Gemini 3 Flash" },
  { id: "grok", name: "Grok" },
];

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

function titleFromId(id: string): string {
  return id
    .replace(/\[[^\]]*\]/g, "")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function parseModelLines(output: string): CursorModelConfig[] {
  const seen = new Set<string>();
  const models: CursorModelConfig[] = [];

  for (const rawLine of stripAnsi(output).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(available|model|models|usage|options|tip[:\s]|[-=])\b/i.test(line)) continue;

    const token = line
      .replace(/^[-*•]\s*/, "")
      .split(/\s+/)[0]
      ?.trim();
    if (!token || token.endsWith(":")) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\[[^\]]*\])?$/.test(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    models.push({ id: token, name: titleFromId(token) || token });
  }

  return models;
}

export function mergeCursorModels(
  primary: CursorModelConfig[],
  fallback: CursorModelConfig[] = STATIC_MODELS,
): CursorModelConfig[] {
  const seen = new Set<string>();
  const merged: CursorModelConfig[] = [];

  for (const model of [...primary, ...fallback]) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    merged.push(model);
  }

  return merged;
}

interface AsyncCommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

function runCursorCommand(command: string, args: string[], timeoutMs: number): Promise<AsyncCommandResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer: NodeJS.Timeout;

    const finish = (result: AsyncCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish({ status: null, stdout, stderr, error: new Error("Cursor model discovery timed out") });
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", (error) => finish({ status: null, stdout, stderr, error }));
    child.once("close", (status) => finish({ status, stdout, stderr }));
  });
}

export async function discoverCursorModelsAsync(): Promise<CursorModelConfig[]> {
  const attempts: string[][] = [["models"], ["--list-models"]];

  for (const command of getCursorAgentCommandCandidates()) {
    for (const args of attempts) {
      const result = await runCursorCommand(command, args, 8000);
      if (result.error || result.status !== 0) continue;
      const discovered = parseModelLines(`${result.stdout}\n${result.stderr}`);
      if (discovered.length > 0) {
        cacheCursorAgentCommand(command);
        return discovered;
      }
    }
  }

  return STATIC_MODELS;
}
