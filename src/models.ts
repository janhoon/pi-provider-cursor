import { spawnSync } from "node:child_process";
import { findCursorAgentCommand } from "./acp-client.js";

export interface CursorModelConfig {
  id: string;
  name: string;
}

const STATIC_MODELS: CursorModelConfig[] = [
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

export function discoverCursorModels(): CursorModelConfig[] {
  const command = findCursorAgentCommand();
  const attempts: string[][] = [["models"], ["--list-models"]];

  for (const args of attempts) {
    const result = spawnSync(command, args, {
      encoding: "utf8",
      timeout: 8000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.error || result.status !== 0) continue;
    const discovered = parseModelLines(`${result.stdout}\n${result.stderr}`);
    if (discovered.length > 0) return discovered;
  }

  return STATIC_MODELS;
}
