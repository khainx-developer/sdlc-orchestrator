import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  deleteKnowledgeDocument,
  listKnowledgeDocuments,
  readKnowledgeDocument,
  readProjectSourceFiles,
  writeKnowledgeDocument,
} from "../../plugins/sdlc/stores/knowledge-storage.js";
import { checkFreshness } from "../../shared/knowledge-freshness.js";
import { checkModule, formatModuleReport } from "../../plugins/sdlc/knowledge/module-check.js";
import { writeIndexPage, isGenerated } from "../../plugins/sdlc/knowledge/index-page.js";
import { run } from "./shared.js";

export function registerKnowledgeTools(server: McpServer): void {
  server.tool(
    "list_knowledge_documents",
    "List saved Markdown knowledge documents for one project. This reads only the separate knowledge store, never the project repository.",
    { project_root: z.string().min(1) },
    (a) => run(() => listKnowledgeDocuments(a.project_root))
  );
  
  server.tool(
    "check_knowledge_freshness",
    "Check whether saved knowledge pages still match the code they cite. No model call: its baseline is the date the page was last saved (the last commit before it), and it asks git which cited files and lines changed since. States: fresh, shifted (cited file changed elsewhere), stale (cited lines changed), broken (cited file gone), unknown (no commit older than the page, or not a git repository). Pass relative_path for one page, or omit it to check every page in the project's knowledge store. It reads the repository only through git and the cited paths, and never scans it.",
    { project_root: z.string().min(1), relative_path: z.string().optional() },
    (a) => run(() => {
      const docs = listKnowledgeDocuments(a.project_root).documents;
      const saved = new Map(docs.map((d) => [d.path, d.updatedAt]));
      const paths = a.relative_path ? [a.relative_path] : docs.map((d) => d.path).filter((p) => !isGenerated(p));
      return paths.map((p) => ({ page: p, ...checkFreshness(a.project_root, readKnowledgeDocument(a.project_root, p).content, saved.get(p)) }));
    })
  );
  
  server.tool(
    "check_knowledge_citations",
    "Check one saved knowledge page against the code it cites. No model call: every `path:line` must exist in the repo, bullets that state facts must cite, a backticked name must appear in the files its bullet cites. Module pages must also have the module headings; other page types are not held to them. Returns ok, the number of citations and a plain-text report you can hand back to the session as repair instructions. It cannot tell whether a sentence is true: use the claim-verification skill for that.",
    { project_root: z.string().min(1), relative_path: z.string().min(1) },
    (a) => run(() => {
      const r = checkModule(a.project_root, readKnowledgeDocument(a.project_root, a.relative_path).content);
      return { page: a.relative_path, ok: r.ok, citations: r.citations, report: formatModuleReport(r) };
    })
  );
  
  server.tool(
    "write_knowledge_index",
    "Regenerate `_index.md` in the knowledge store: a generated overview page listing every knowledge page with its type, summary, scope, saved date and freshness. It is the one page that is overwritten without asking, because it is generated.",
    { project_root: z.string().min(1) },
    (a) => run(() => writeIndexPage(a.project_root))
  );
  
  server.tool(
    "read_knowledge_document",
    "Read one Markdown document from the project's separate knowledge store. Rejects absolute paths, traversal, and symlinks.",
    { project_root: z.string().min(1), relative_path: z.string().min(1) },
    (a) => run(() => readKnowledgeDocument(a.project_root, a.relative_path))
  );
  
  server.tool(
    "write_knowledge_document",
    "Create or explicitly overwrite one Markdown document in the project's separate knowledge store. Overwriting is disabled by default; only set overwrite=true after the user approves replacement.",
    { project_root: z.string().min(1), relative_path: z.string().min(1), content: z.string(), overwrite: z.boolean().default(false) },
    (a) => run(() => writeKnowledgeDocument(a.project_root, a.relative_path, a.content, a.overwrite))
  );
  
  server.tool(
    "delete_knowledge_document",
    "Delete one Markdown document from the project's separate knowledge store, for example the weaker copy after two pages were merged. It cannot be undone. Set confirmed=true only after the user approved deleting this exact page. Regenerate the index afterwards with write_knowledge_index.",
    { project_root: z.string().min(1), relative_path: z.string().min(1), confirmed: z.boolean().default(false) },
    (a) => run(() => {
      if (!a.confirmed) throw new Error(`Deleting ${a.relative_path} needs the user's approval; set confirmed=true only after they approve this exact page`);
      return deleteKnowledgeDocument(a.project_root, a.relative_path);
    })
  );

  server.tool(
    "read_project_source_files",
    "Read only the exact relative source-file paths explicitly supplied by the user. No directory listing, globbing, recursive traversal, or repository scan is performed. Secret-like files are denied, content is size-capped and redacted, and returned lines are numbered.",
    { project_root: z.string().min(1), relative_paths: z.array(z.string().min(1)).min(1).max(12) },
    (a) => run(() => readProjectSourceFiles(a.project_root, a.relative_paths))
  );
}
