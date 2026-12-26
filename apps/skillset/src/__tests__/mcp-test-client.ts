import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

type Json = Record<string, unknown>;

export interface McpAnswer {
  readonly error?: { readonly code: number; readonly data?: Json; readonly message: string };
  readonly id: number | string | null;
  readonly result?: Json;
}

export interface McpToolAnswer {
  readonly content: readonly { readonly text: string; readonly type: string }[];
  readonly isError: boolean;
  readonly structuredContent: Json;
}

/**
 * A client for `skillset trial serve`, which it starts as its own process and
 * talks to over that process's standard input and output, one JSON message a line.
 */
export class McpTestClient {
  readonly #process: Bun.Subprocess<"pipe", "pipe", "pipe">;
  readonly #waiting = new Map<number | string | null, (answer: McpAnswer) => void>();
  readonly #done: Promise<void>;
  readonly lines: string[] = [];
  #next = 1;

  constructor(root: string, ...flags: readonly string[]) {
    this.#process = Bun.spawn({
      cmd: skillsetCliArgv("trial", "serve", "--root", root, ...flags),
      env: process.env,
      stderr: "pipe",
      stdin: "pipe",
      stdout: "pipe",
    });
    this.#done = this.#read();
  }

  async #read(): Promise<void> {
    const decoder = new TextDecoder();
    let pending = "";
    for await (const chunk of this.#process.stdout) {
      pending += decoder.decode(chunk, { stream: true });
      for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        this.lines.push(line);
        // Everything on standard output is a protocol message, so a line that isn't JSON fails here.
        const answer = JSON.parse(line) as McpAnswer & { readonly jsonrpc: string };
        if (answer.jsonrpc !== "2.0") throw new Error(`not a JSON-RPC message: ${line}`);
        this.#waiting.get(answer.id)?.(answer);
        this.#waiting.delete(answer.id);
      }
    }
    if (pending !== "") throw new Error(`the server ended in the middle of a line: ${pending}`);
  }

  /** Send one line as it is, and wait for the answer with `id`. */
  raw(line: string, id: number | string | null): Promise<McpAnswer> {
    const answer = new Promise<McpAnswer>((resolve) => this.#waiting.set(id, resolve));
    this.#process.stdin.write(`${line}\n`);
    this.#process.stdin.flush();
    return answer;
  }

  request(method: string, params?: Json): Promise<McpAnswer> {
    const id = this.#next;
    this.#next += 1;
    return this.raw(JSON.stringify({ id, jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }), id);
  }

  notify(method: string): void {
    this.#process.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
    this.#process.stdin.flush();
  }

  /** The handshake a client opens with. */
  async initialize(protocolVersion = "2025-11-25"): Promise<Json> {
    const { result } = await this.request("initialize", { capabilities: {}, clientInfo: { name: "skillset-test", version: "0" }, protocolVersion });
    if (result === undefined) throw new Error("initialize failed");
    this.notify("notifications/initialized");
    return result;
  }

  async tools(): Promise<readonly { readonly annotations: Json; readonly inputSchema: Json; readonly name: string }[]> {
    const { result } = await this.request("tools/list");
    return (result?.tools ?? []) as readonly { readonly annotations: Json; readonly inputSchema: Json; readonly name: string }[];
  }

  /** Call a tool that the server has. A protocol error throws. */
  async call(name: string, args: Json = {}): Promise<McpToolAnswer> {
    const { error, result } = await this.request("tools/call", { arguments: args, name });
    if (result === undefined) throw new Error(`tools/call ${name} failed: ${error?.code} ${error?.message}`);
    return result as unknown as McpToolAnswer;
  }

  /** Close the server's input, which ends it, and give its exit code and what it wrote to standard error. */
  async close(): Promise<{ readonly exitCode: number; readonly stderr: string }> {
    this.#process.stdin.end();
    const [stderr, exitCode] = await Promise.all([new Response(this.#process.stderr).text(), this.#process.exited]);
    await this.#done;
    return { exitCode, stderr };
  }
}
