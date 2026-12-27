/**
 * A Model Context Protocol server over standard input and output, for tools
 * only. It implements the handshake revisions of the protocol: `initialize`
 * with version negotiation, `ping`, `tools/list`, and `tools/call`. It has no
 * resources, prompts, sampling, or network transport, and it starts nothing.
 *
 * Each message is one line of JSON. Messages are handled one at a time, in the
 * order they arrive, so two calls never run at once.
 */

/**
 * The revisions this server speaks, newest first. All of them open with
 * `initialize`. 2025-03-26 is left out, because it alone requires a server to
 * take a batch of messages, and this one takes them one at a time.
 */
export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2024-11-05"] as const;

const PARSE_ERROR = -32_700;
const INVALID_REQUEST = -32_600;
const METHOD_NOT_FOUND = -32_601;
const INVALID_PARAMS = -32_602;
const INTERNAL_ERROR = -32_603;

/** The longest line read, in bytes and without its line break. A longer one is answered with a parse error and dropped. */
export const MAX_LINE_BYTES = 4 * 1024 * 1024;

type Json = Record<string, unknown>;
type RequestId = number | string;

export interface McpToolResult {
  readonly content: readonly { readonly text: string; readonly type: "text" }[];
  readonly isError: boolean;
  readonly structuredContent: Json;
}

export interface McpTool {
  readonly annotations: {
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint: boolean;
    readonly readOnlyHint: boolean;
  };
  /** Never throws for something the caller did: that is a result with `isError`. */
  readonly call: (args: Json) => Promise<McpToolResult>;
  readonly description: string;
  readonly inputSchema: Json;
  readonly name: string;
  readonly title: string;
}

export interface McpServerOptions {
  readonly input: AsyncIterable<string | Uint8Array>;
  readonly instructions: string;
  readonly name: string;
  /** Why a tool that isn't listed can't be called, for a name the server knows and withholds. */
  readonly refusal?: (tool: string) => string | undefined;
  /** Stops the server after the message it is on, when nobody can read its answers. */
  readonly signal?: AbortSignal;
  readonly tools: readonly McpTool[];
  readonly version: string;
  readonly write: (line: string) => void;
}

class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: Json) {
    super(message);
  }
}

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is RequestId => typeof value === "string" || (typeof value === "number" && Number.isFinite(value));

/** Serve until the input ends. */
export async function serveMcp(options: McpServerOptions): Promise<void> {
  const { tools, write } = options;
  let initialized = false;
  const send = (message: Json) => write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const fail = (id: RequestId | null, { code, data, message }: RpcError) =>
    send({ error: { code, message, ...(data === undefined ? {} : { data }) }, id });

  const request = async (method: string, params: Json): Promise<Json> => {
    if (method === "ping") return {};
    if (method === "initialize") {
      const asked = params.protocolVersion;
      if (typeof asked !== "string") throw new RpcError(INVALID_PARAMS, "initialize needs params.protocolVersion");
      initialized = true;
      return {
        capabilities: { tools: { listChanged: false } },
        instructions: options.instructions,
        // The version asked for when this server speaks it, and otherwise its newest, which the client can refuse.
        protocolVersion: MCP_PROTOCOL_VERSIONS.find((version) => version === asked) ?? MCP_PROTOCOL_VERSIONS[0],
        serverInfo: { name: options.name, version: options.version },
      };
    }
    if (method !== "tools/list" && method !== "tools/call") throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`);
    if (!initialized) throw new RpcError(INVALID_REQUEST, `${method} came before initialize; this server speaks ${MCP_PROTOCOL_VERSIONS.join(", ")}`);
    if (method === "tools/list") {
      if (params.cursor !== undefined) throw new RpcError(INVALID_PARAMS, "the list has one page, so it takes no cursor");
      return {
        tools: tools.map(({ annotations, description, inputSchema, name, title }) => ({ annotations: { ...annotations, title }, description, inputSchema, name, title })),
      };
    }
    const { arguments: args = {}, name } = params;
    if (typeof name !== "string") throw new RpcError(INVALID_PARAMS, "tools/call needs params.name");
    const tool = tools.find((one) => one.name === name);
    if (tool === undefined) {
      const refusal = options.refusal?.(name);
      throw new RpcError(INVALID_PARAMS, refusal === undefined ? `Unknown tool: ${name}` : `Unknown tool: ${name}. ${refusal}`);
    }
    if (!isRecord(args)) throw new RpcError(INVALID_PARAMS, "params.arguments must be an object");
    return { ...await tool.call(args) };
  };

  const handle = async (line: string): Promise<void> => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return fail(null, new RpcError(PARSE_ERROR, "Parse error: a message is one line of JSON"));
    }
    if (!isRecord(message) || message.jsonrpc !== "2.0") {
      return fail(null, new RpcError(INVALID_REQUEST, Array.isArray(message) ? "Invalid Request: batches are not supported" : "Invalid Request"));
    }
    const { id, method, params = {} } = message;
    // A response to a request, which this server never sends.
    if (method === undefined && ("result" in message || "error" in message)) return;
    if (typeof method !== "string" || (id !== undefined && !isId(id))) return fail(isId(id) ? id : null, new RpcError(INVALID_REQUEST, "Invalid Request"));
    // A notification gets no answer, whatever it is.
    if (id === undefined) return;
    try {
      if (!isRecord(params)) throw new RpcError(INVALID_PARAMS, "params must be an object");
      send({ id, result: await request(method, params) });
    } catch (error) {
      fail(id, error instanceof RpcError ? error : new RpcError(INTERNAL_ERROR, `Internal error: ${error instanceof Error ? error.message : String(error)}`));
    }
  };

  try {
    for await (const line of linesOf(options.input)) {
      if (options.signal?.aborted === true) return;
      if (line === undefined) fail(null, new RpcError(PARSE_ERROR, "Parse error: the message is too long"));
      else if (line.trim() !== "") await handle(line);
    }
  } catch (error) {
    // Input that was closed because the server is stopping ends in an error, and that is the end it asked for.
    if (options.signal?.aborted !== true) throw error;
  }
}

const LINE_FEED = 10;

/** Each line of the input, or `undefined` for one that is too long. No more than one line's limit is kept in memory. */
async function* linesOf(input: McpServerOptions["input"]): AsyncGenerator<string | undefined> {
  const encoder = new TextEncoder();
  let parts: Uint8Array[] = [];
  let length = 0;
  let isTooLong = false;
  for await (const chunk of input) {
    const bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk;
    for (let start = 0; start < bytes.length;) {
      const found = bytes.indexOf(LINE_FEED, start);
      const end = found === -1 ? bytes.length : found;
      length += end - start;
      if (!isTooLong && length > MAX_LINE_BYTES) {
        isTooLong = true;
        parts = [];
        yield undefined;
      }
      if (!isTooLong) parts.push(bytes.subarray(start, end));
      if (found !== -1) {
        if (!isTooLong) yield decode(parts);
        parts = [];
        length = 0;
        isTooLong = false;
      }
      start = end + 1;
    }
  }
  if (!isTooLong && length > 0) yield decode(parts);
}

const decode = (parts: readonly Uint8Array[]): string => new TextDecoder().decode(Buffer.concat(parts));
