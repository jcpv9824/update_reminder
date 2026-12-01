import type { DocEnriquecido } from "../tipos";
import { validarArchivoPrivado, type ArchivoPrivado } from "./archivosPrivados";

// Memory-only staging. Temporary identities never enter SQL, object storage or a draft API body.
export function createPendingImages() {
  const local = new Map<string, { file: File; key: string; result?: ArchivoPrivado; attemptedAt?: number; committed?: boolean }>();
  const isLocalImage = (node: DocEnriquecido) =>
    node.type === "inlineImage" && typeof node.attrs?.fileId === "string" && local.has(node.attrs.fileId);
  function map(doc: DocEnriquecido, visit: (id: string, node: DocEnriquecido) => DocEnriquecido | null): DocEnriquecido | null {
    if (isLocalImage(doc)) return visit(doc.attrs!.fileId, doc);
    if (!doc.content) return doc;
    return { ...doc, content: doc.content.flatMap(child => {
      const mapped = map(child, visit);
      return mapped ? [mapped] : [];
    }) };
  }
  function ids(doc: DocEnriquecido | null) {
    const result = new Set<string>();
    if (doc) map(doc, (id, node) => { result.add(id); return node; });
    return result;
  }
  return {
    add(file: File): ArchivoPrivado {
      validarArchivoPrivado(file, "imagen");
      if (local.size >= 20) throw new Error("Guarda o vuelve a abrir el borrador antes de agregar más imágenes.");
      const fileId = crypto.randomUUID();
      local.set(fileId, { file, key: crypto.randomUUID() });
      return { fileId, name: file.name, mime: file.type, bytes: file.size };
    },
    file: (id: string) => local.get(id)?.file,
    has: (doc: DocEnriquecido | null) => ids(doc).size > 0,
    withoutPending: (doc: DocEnriquecido | null) => doc ? map(doc, () => null) : null,
    committed(doc: DocEnriquecido | null) {
      for (const id of ids(doc)) local.get(id)!.committed = true;
    },
    async resolve(doc: DocEnriquecido | null, upload: (file: File, key: string) => Promise<ArchivoPrivado>) {
      if (!doc) return doc;
      for (const id of ids(doc)) {
        const item = local.get(id)!;
        // A verified but unlinked upload expires in 24h. Renew before the
        // deadline if a failed save left the editor open overnight.
        if (!item.committed && item.attemptedAt !== undefined && Date.now() - item.attemptedAt >= 23 * 3600_000) {
          item.key = crypto.randomUUID();
          item.result = undefined;
          item.attemptedAt = undefined;
        }
        item.attemptedAt ??= Date.now();
        item.result ??= await upload(item.file, item.key);
      }
      return map(doc, (id, node) => ({ ...node, attrs: { ...node.attrs, fileId: local.get(id)!.result!.fileId } }));
    },
  };
}
