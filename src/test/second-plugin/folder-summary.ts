import type { ExecutionRequest, FactoryClient, UsageFilter } from "../../ai-factory-core/client.js";
import type { ExecutionEvent } from "../../ai-factory-core/events/bus.js";
import type { ExecutionRecord } from "../../ai-factory-core/execution/record.js";

export const PLUGIN_ID = "folder-summary";

export interface FolderSummary {
  id: string;
  folder: string;
  status: ExecutionRecord["status"];
  text?: string;
  error?: string;
}

const summaryOf = (r: ExecutionRecord): FolderSummary => ({
  id: r.id,
  folder: r.workspace.root,
  status: r.status,
  text: r.output?.trim() || undefined,
  error: r.exit?.error,
});

export class FolderSummaryPlugin {
  constructor(private client: FactoryClient, private worker?: string) {}

  private request(folder: string, key: string): ExecutionRequest {
    return {
      idempotencyKey: `${PLUGIN_ID}:${key}`,
      pluginId: PLUGIN_ID,
      prompt: "Summarise this folder in one short paragraph. Do not change any file.",
      workspace: { root: folder },
      permission: "read-only",
      requirements: this.worker ? { platform: this.worker } : undefined,
      limits: { timeoutMs: 20000 },
      metadata: { folder_key: key },
    };
  }

  async start(folder: string, key = folder): Promise<string> {
    return (await this.client.submit(this.request(folder, key))).id;
  }

  async result(id: string, waitSeconds = 20): Promise<FolderSummary> {
    return summaryOf(await this.client.get(id, waitSeconds));
  }

  async stop(id: string, reason?: string): Promise<FolderSummary> {
    return summaryOf(await this.client.cancel(id, reason));
  }

  async history(limit?: number): Promise<FolderSummary[]> {
    return (await this.client.list({ pluginId: PLUGIN_ID, limit })).map(summaryOf);
  }

  async cost(filter: UsageFilter = {}) {
    return this.client.usage({ ...filter, match: { ...filter.match, plugin_id: PLUGIN_ID } });
  }

  async workerIds(): Promise<string[]> {
    return (await this.client.workers()).map((w) => w.id);
  }

  watch(handler: (event: ExecutionEvent) => void): () => void {
    return this.client.subscribe((e) => { if (e.metadata.folder_key !== undefined) handler(e); });
  }
}
