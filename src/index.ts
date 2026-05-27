import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { discoverCursorModels } from "./models.js";
import { disposeCursorSessions, streamCursorAcp } from "./provider.js";

const PROVIDER_ID = "cursor-acp";
const API_ID = "cursor-acp";

export default async function cursorProviderExtension(pi: ExtensionAPI) {
  const cursorModels = discoverCursorModels();

  pi.registerProvider(PROVIDER_ID, {
    name: "Cursor ACP (Pi tools)",
    baseUrl: "acp://cursor",
    apiKey: "CURSOR_API_KEY",
    api: API_ID,
    models: cursorModels.map((model) => ({
      id: model.id,
      name: model.name,
      reasoning: /thinking|reasoning|codex|gpt-5|opus|sonnet/i.test(model.id),
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200000,
      maxTokens: 16384,
    })),
    streamSimple: streamCursorAcp,
  });

  pi.on("session_shutdown", async () => {
    await disposeCursorSessions();
  });
}
