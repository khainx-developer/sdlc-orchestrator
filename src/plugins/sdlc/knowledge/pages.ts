import { deleteKnowledgeDocument, listKnowledgeDocuments, readKnowledgeDocument } from "../stores/knowledge-storage.js";
import { checkFreshness } from "../../../shared/knowledge-freshness.js";
import { checkModule, formatModuleReport } from "./module-check.js";
import { isGenerated } from "./index-page.js";

export function checkKnowledgeFreshness(project_root: string, relative_path?: string) {
  const docs = listKnowledgeDocuments(project_root).documents;
  const saved = new Map(docs.map((d) => [d.path, d.updatedAt]));
  const paths = relative_path ? [relative_path] : docs.map((d) => d.path).filter((p) => !isGenerated(p));
  return paths.map((p) => ({ page: p, ...checkFreshness(project_root, readKnowledgeDocument(project_root, p).content, saved.get(p)) }));
}

export function checkKnowledgeCitations(project_root: string, relative_path: string) {
  const r = checkModule(project_root, readKnowledgeDocument(project_root, relative_path).content);
  return { page: relative_path, ok: r.ok, citations: r.citations, report: formatModuleReport(r) };
}

export function removeKnowledgePage(project_root: string, relative_path: string, confirmed: boolean) {
  if (!confirmed) throw new Error(`Deleting ${relative_path} needs the user's approval; set confirmed=true only after they approve this exact page`);
  return deleteKnowledgeDocument(project_root, relative_path);
}
