import { createHash } from "node:crypto";
import { CatalogDirectoryError } from "./catalogCustomerDirectory";

export class CatalogDocumentPageChanged extends Error {}

export function parseDocumentPage(query: URLSearchParams): string | undefined {
  const values = query.getAll("documents");
  if (!values.length) return undefined;
  const [value] = values;
  if (values.length !== 1 || (value !== "deferred" && !/^[0-9a-f]{64}$/.test(value))) {
    throw new CatalogDirectoryError("invalid_filter");
  }
  query.delete("documents");
  return value;
}

/** The fingerprint is a consistency check. Every request independently authorizes and rebuilds its page. */
export function documentPageKey(actorId: string, sources: ReadonlySet<string>, filters: object,
  revisionStamp: string | undefined, page: object): string {
  return createHash("sha256").update(JSON.stringify([actorId, [...sources].sort(), filters, revisionStamp, page])).digest("hex");
}

export function sameSources(first: ReadonlySet<string>, second: ReadonlySet<string>): boolean {
  return first.size === second.size && [...first].every(id => second.has(id));
}

export const pageChanged = { error: "La página del catálogo cambió. Actualice la lista." };
