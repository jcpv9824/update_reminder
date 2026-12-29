import { useQuery } from "@tanstack/react-query";
import type { ApiError } from "../api/client";

export type CatalogDocumentResponse = {
  documentPage: string;
  documents: readonly { customerId: string; displayDocument: string }[];
};

/** Keep optional IDs independent of list loading, pagination and recovery. */
export function useCatalogDocuments(scope: string, documentPage: string | undefined, updatedAt: number,
  load: (documentPage: string, signal: AbortSignal) => Promise<CatalogDocumentResponse>) {
  const query = useQuery({
    queryKey: ["catalogo-documentos", scope, documentPage, updatedAt],
    enabled: !!documentPage,
    queryFn: async ({ signal }) => {
      const result = await load(documentPage!, signal);
      signal.throwIfAborted();
      if (result.documentPage !== documentPage) throw new Error("La página del catálogo cambió.");
      return new Map(result.documents.map(row => [row.customerId, row.displayDocument]));
    },
    retry: false,
    gcTime: 0,
  });
  const status = (query.error as ApiError | null)?.status;
  return {
    documents: query.data,
    pending: !!documentPage && query.isFetching,
    denied: status === 401 || status === 403,
  };
}
