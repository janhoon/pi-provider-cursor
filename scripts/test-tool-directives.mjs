import assert from "node:assert/strict";
import { parsePiToolCalls } from "../src/tool-directives.ts";

const allowed = new Set(["read", "bash"]);

function parse(text) {
  return parsePiToolCalls(text, allowed);
}

{
  const result = parse('```pi-tool-call\n{"name":"read","arguments":{"path":"README.md"}}\n```');
  assert.equal(result.violation, undefined);
  assert.equal(result.calls.length, 1);
  assert.deepEqual(result.calls[0], { name: "read", arguments: { path: "README.md" } });
}

{
  const result = parse(
    '```pi-tool-call\n{"name":"read","arguments":{"path":"README.md"}}\n```\n' +
      '```pi-tool-call\n{"name":"bash","arguments":{"command":"printf ok"}}\n```',
  );
  assert.equal(result.violation, undefined);
  assert.deepEqual(result.calls.map((call) => call.name), ["read", "bash"]);
}

{
  const result = parse(
    '```pi-tool-call\n[{"name":"read","arguments":{"path":"README.md"}},{"name":"bash","arguments":{"command":"printf ok"}}]\n```',
  );
  assert.equal(result.violation, undefined);
  assert.deepEqual(result.calls.map((call) => call.name), ["read", "bash"]);
}

{
  const result = parse(
    '```pi-tool-call\n{"calls":[{"name":"read","arguments":{"path":"README.md"}},{"name":"bash","arguments":{"command":"printf ok"}}]}\n```',
  );
  assert.equal(result.violation, undefined);
  assert.deepEqual(result.calls.map((call) => call.name), ["read", "bash"]);
}

{
  const result = parse(
    '```pi-tool-call\n{"toolCalls":[{"name":"read","args":{"path":"README.md"}},{"name":"bash","args":{"command":"printf ok"}}]}\n```',
  );
  assert.equal(result.violation, undefined);
  assert.deepEqual(result.calls.map((call) => call.name), ["read", "bash"]);
}

{
  const payload = JSON.stringify({
    name: "write",
    arguments: {
      path: "/tmp/README.md",
      content: "# Demo\n\n```bash\nnpm test\n```\n",
    },
  });
  const result = parsePiToolCalls("```pi-tool-call\n" + payload + "\n```", new Set(["write"]));
  assert.equal(result.violation, undefined);
  assert.equal(result.calls.length, 1);
  assert.equal(result.calls[0].name, "write");
  assert.equal(result.calls[0].arguments.content, "# Demo\n\n```bash\nnpm test\n```\n");
}

{
  const result = parse('prose\n```pi-tool-call\n{"name":"read","arguments":{"path":"README.md"}}\n```');
  assert.match(result.violation ?? "", /mixed prose/);
}

{
  const result = parse('```pi-tool-call\n[{"name":"missing","arguments":{}}]\n```');
  assert.match(result.violation ?? "", /Unknown Pi tool/);
}

console.log("tool directive parser tests passed");
