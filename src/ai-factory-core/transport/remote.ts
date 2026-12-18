import { request, get } from "node:http";
import type { FactoryClient, ExecutionFilter, ExecutionRequest, UsageFilter, WorkerInfo } from "../client.js";
import type { ExecutionRecord } from "../execution/record.js";
import type { ExecutionEvent } from "../events/bus.js";
import type { UsageTotals } from "../usage/usage.js";
import type { CallableMethod } from "./server.js";

export class RemoteFactoryClient implements FactoryClient {
  constructor(private readonly baseUrl: string, private readonly token: string) {}

  private call<T>(method: CallableMethod, args: unknown[]): Promise<T> {
    const url = new URL("/call", this.baseUrl);
    return new Promise<T>((ok, fail) => {
      const req = request(url, { method: "POST", headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" } }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          let body: { ok?: boolean; result?: T; error?: string };
          try { body = JSON.parse(text); } catch { return fail(new Error(`the factory answered with something that is not JSON (status ${res.statusCode})`)); }
          if (body.ok) ok(body.result as T);
          else fail(new Error(body.error ?? `the factory refused the call (status ${res.statusCode})`));
        });
      });
      req.on("error", fail);
      req.end(JSON.stringify({ method, args }));
    });
  }

  submit(r: ExecutionRequest) { return this.call<ExecutionRecord>("submit", [r]); }
  get(id: string, waitSeconds?: number) { return this.call<ExecutionRecord>("get", [id, waitSeconds]); }
  cancel(id: string, reason?: string) { return this.call<ExecutionRecord>("cancel", [id, reason]); }
  list(filter?: ExecutionFilter) { return this.call<ExecutionRecord[]>("list", [filter]); }
  workers() { return this.call<WorkerInfo[]>("workers", []); }
  usage(filter?: UsageFilter) { return this.call<UsageTotals>("usage", [filter]); }

  subscribe(handler: (event: ExecutionEvent) => void): () => void {
    const req = get(new URL("/events", this.baseUrl), { headers: { authorization: `Bearer ${this.token}` } }, (res) => {
      let buffer = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk;
        for (let i = buffer.indexOf("\n\n"); i >= 0; i = buffer.indexOf("\n\n")) {
          const frame = buffer.slice(0, i);
          buffer = buffer.slice(i + 2);
          if (!frame.startsWith("data: ")) continue;
          try { handler(JSON.parse(frame.slice(6))); } catch { continue; }
        }
      });
      res.on("error", () => undefined);
    });
    req.on("error", () => undefined);
    return () => req.destroy();
  }
}
