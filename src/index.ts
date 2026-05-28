import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  STATIC_MODELS,
  discoverCursorModelsAsync,
  mergeCursorModels,
  type CursorModelConfig,
} from "./models.js";
import { disposeCursorSessions, streamCursorAcp } from "./provider.js";

const PROVIDER_ID = "cursor-acp";
const API_ID = "cursor-acp";

function toProviderModels(cursorModels: CursorModelConfig[]) {
  return cursorModels.map((model) => ({
    id: model.id,
    name: model.name,
    reasoning: /thinking|reasoning|codex|gpt-5|opus|sonnet/i.test(model.id),
    input: ["text" as const],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200000,
    maxTokens: 16384,
  }));
}

function sameModelList(a: CursorModelConfig[], b: CursorModelConfig[]): boolean {
  return (
    a.length === b.length
    && a.every((model, index) => model.id === b[index]?.id && model.name === b[index]?.name)
  );
}

export default async function cursorProviderExtension(pi: ExtensionAPI) {
  let registeredModels = STATIC_MODELS;
  let discoveryPromise: Promise<void> | undefined;

  function registerCursorProvider(cursorModels: CursorModelConfig[]): void {
    registeredModels = cursorModels;
    pi.registerProvider(PROVIDER_ID, {
      name: "Cursor ACP (Pi tools)",
      baseUrl: "acp://cursor",
      apiKey: "CURSOR_API_KEY",
      api: API_ID,
      models: toProviderModels(cursorModels),
      streamSimple: (model, context, options) => {
        const stream = streamCursorAcp(model, context, options);
        setTimeout(() => {
          void ensureCursorModelsDiscovered();
        }, 0);
        return stream;
      },
    });
  }

  function ensureCursorModelsDiscovered(): Promise<void> {
    if (discoveryPromise) return discoveryPromise;

    discoveryPromise = discoverCursorModelsAsync()
      .then((discoveredModels) => {
        const cursorModels = mergeCursorModels(discoveredModels, STATIC_MODELS);
        if (!sameModelList(registeredModels, cursorModels)) {
          registerCursorProvider(cursorModels);
        }
      })
      .catch((error) => {
        if (process.env.PI_CURSOR_DEBUG) {
          process.stderr.write(`[cursor-acp] model discovery failed: ${error instanceof Error ? error.message : error}\n`);
        }
      });

    return discoveryPromise;
  }

  registerCursorProvider(STATIC_MODELS);

  pi.on("session_shutdown", async () => {
    await disposeCursorSessions();
  });
}
