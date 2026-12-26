import { describe, expect, test } from "bun:test";

import { MCP_PROTOCOL_VERSIONS, serveMcp, type McpTool } from "../mcp-stdio";

type Json = Record<string, unknown>;

const echo: McpTool = {
  annotations: { openWorldHint: false, readOnlyHint: true },
  call: async (args) => {
    if (args.explode === true) throw new Error("boom");
    return { content: [{ text: JSON.stringify(args), type: "text" }], isError: args.fail === true, structuredContent: args };
  },
  description: "Give back what it is given.",
  inputSchema: { type: "object" },
  name: "echo",
  title: "Echo",
};

/** Feed the server these lines, in whatever chunks, and give every message it wrote. */
async function serve(lines: readonly (Json | string)[], chunks?: (text: string) => readonly (string | Uint8Array)[]): Promise<Json[]> {
  const written: string[] = [];
  const text = lines.map((line) => `${typeof line === "string" ? line : JSON.stringify(line)}\n`).join("");
  await serveMcp({
    input: (async function* input() {
      yield* chunks?.(text) ?? [text];
    })(),
    instructions: "Test.",
    name: "test",
    refusal: (tool) => tool === "locked" ? "It is off." : undefined,
    tools: [echo],
    version: "1.2.3",
    write: (line) => void written.push(line),
  });
  for (const line of written) expect(line.endsWith("\n") && !line.slice(0, -1).includes("\n")).toBe(true);
  return written.map((line) => JSON.parse(line) as Json);
}

const request = (id: number | string, method: string, params?: Json): Json => ({ id, jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
const initialize = (protocolVersion: unknown = MCP_PROTOCOL_VERSIONS[0]) => request(0, "initialize", { capabilities: {}, clientInfo: { name: "c", version: "0" }, protocolVersion });
const errorOf = (message: Json | undefined) => (message?.error as { readonly code: number; readonly message: string } | undefined);

describe("the MCP server over stdio", () => {
  test("negotiates a version it speaks, and offers its newest for one it doesn't", async () => {
    for (const version of MCP_PROTOCOL_VERSIONS) {
      const [answer] = await serve([initialize(version)]);
      expect(answer).toEqual({
        id: 0,
        jsonrpc: "2.0",
        result: {
          capabilities: { tools: { listChanged: false } },
          instructions: "Test.",
          protocolVersion: version,
          serverInfo: { name: "test", version: "1.2.3" },
        },
      });
    }
    for (const version of ["2026-07-28", "1999-01-01", ""]) {
      const [answer] = await serve([initialize(version)]);
      expect((answer?.result as Json).protocolVersion).toBe("2025-11-25");
    }
    expect(errorOf((await serve([initialize(7)]))[0])?.code).toBe(-32_602);
    expect(errorOf((await serve([request(0, "initialize")]))[0])?.code).toBe(-32_602);
  });

  test("answers ping at any time, and lists and calls tools only after initialize", async () => {
    const [ping, early, called, , listed, after] = await serve([
      request("a", "ping"),
      request(1, "tools/list"),
      request(2, "tools/call", { arguments: {}, name: "echo" }),
      initialize(),
      request(3, "tools/list", {}),
      request(4, "tools/call", { arguments: { n: 1 }, name: "echo" }),
    ]);
    expect(ping).toEqual({ id: "a", jsonrpc: "2.0", result: {} });
    expect(errorOf(early)).toMatchObject({ code: -32_600, message: expect.stringContaining("came before initialize") });
    expect(errorOf(called)?.code).toBe(-32_600);
    expect(listed?.result).toEqual({
      tools: [{
        annotations: { openWorldHint: false, readOnlyHint: true, title: "Echo" },
        description: "Give back what it is given.",
        inputSchema: { type: "object" },
        name: "echo",
        title: "Echo",
      }],
    });
    expect(after?.result).toEqual({ content: [{ text: `{"n":1}`, type: "text" }], isError: false, structuredContent: { n: 1 } });
  });

  test("gives each kind of error its own code", async () => {
    const answers = await serve([
      initialize(),
      "{ not json",
      "[]",
      `[${JSON.stringify(request(9, "ping"))}]`,
      `"text"`,
      { id: 1, method: "ping" },
      { id: {}, jsonrpc: "2.0", method: "ping" },
      { id: 2, jsonrpc: "2.0", method: 5 },
      request(3, "server/discover", {}),
      request(4, "resources/list"),
      request(5, "tools/call", { name: "missing" }),
      request(6, "tools/call", { name: "locked" }),
      request(7, "tools/call", {}),
      request(8, "tools/call", { arguments: [], name: "echo" }),
      request(9, "tools/list", { cursor: "next" }),
      { id: 10, jsonrpc: "2.0", method: "ping", params: [] },
      request(11, "tools/call", { arguments: { explode: true }, name: "echo" }),
      request(12, "tools/call", { arguments: { fail: true }, name: "echo" }),
    ]);
    expect(answers.slice(1).map((answer) => [answer.id, errorOf(answer)?.code])).toEqual([
      [null, -32_700],
      [null, -32_600],
      [null, -32_600],
      [null, -32_600],
      [null, -32_600],
      [null, -32_600],
      [2, -32_600],
      [3, -32_601],
      [4, -32_601],
      [5, -32_602],
      [6, -32_602],
      [7, -32_602],
      [8, -32_602],
      [9, -32_602],
      [10, -32_602],
      [11, -32_603],
      // What a tool reports about its own work is a result, not a protocol error.
      [12, undefined],
    ]);
    expect(errorOf(answers[2])?.message).toBe("Invalid Request: batches are not supported");
    expect(errorOf(answers[10])?.message).toBe("Unknown tool: missing");
    expect(errorOf(answers[11])?.message).toBe("Unknown tool: locked. It is off.");
    expect(errorOf(answers[16])?.message).toBe("Internal error: boom");
    expect((answers[17]?.result as Json).isError).toBe(true);
  });

  test("never answers a notification or a response, and ignores blank lines", async () => {
    const answers = await serve([
      initialize(),
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } },
      { jsonrpc: "2.0", method: "tools/call", params: { name: "echo" } },
      { id: 5, jsonrpc: "2.0", result: {} },
      { error: { code: 1, message: "x" }, id: 6, jsonrpc: "2.0" },
      "",
      "   ",
      request(1, "ping"),
    ]);
    expect(answers.map(({ id }) => id)).toEqual([0, 1]);
  });

  test("reads a message split across chunks, with either line ending, and one without a last newline", async () => {
    const lines = [initialize(), request(1, "tools/call", { arguments: { text: "héllo ✓" }, name: "echo" }), request(2, "ping")];
    const bytes = (text: string) => {
      const all = new TextEncoder().encode(text.replaceAll("\n", "\r\n").replace(/\r\n$/u, ""));
      // Three bytes at a time, which splits the characters that take more than one.
      return Array.from({ length: Math.ceil(all.length / 3) }, (_, index) => all.slice(index * 3, index * 3 + 3));
    };
    const answers = await serve(lines, bytes);
    expect(answers.map(({ id }) => id)).toEqual([0, 1, 2]);
    expect(((answers[1]?.result as Json).structuredContent as Json).text).toBe("héllo ✓");
  });

  test("drops a line that is too long and carries on", async () => {
    const answers = await serve([initialize(), "x".repeat(5 * 1024 * 1024), request(1, "ping")], (text) => {
      const middle = text.indexOf("x");
      return [text.slice(0, middle), text.slice(middle, middle + 4 * 1024 * 1024 + 1), text.slice(middle + 4 * 1024 * 1024 + 1)];
    });
    expect(answers.map((answer) => [answer.id, errorOf(answer)?.code])).toEqual([[0, undefined], [null, -32_700], [1, undefined]]);
  });
});
