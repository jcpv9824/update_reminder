import { createHash } from "node:crypto";

/*
  Tableros BI — lista de tableros guardada en parametros_web.PowerBiTableros
  (formato de SAG Web: [{"id":1,"tipo":"Contable","url":"https://..."}]).
  Funciones puras: sin SQL ni red (ESPEC §4).
*/

export type StoredDashboard = { id: number; tipo: string; url: string; extra: Record<string, unknown> };

export type ParseDashboardsResult = { ok: true; items: StoredDashboard[] } | { ok: false; message: string };

export type DashboardMergeAction = { tipo: string; action: "added" | "replaced" };

export type MergeDashboardsResult = {
  items: StoredDashboard[];
  json: string;
  actions: DashboardMergeAction[];
  orderBefore: string[];
  orderAfter: string[];
};

const FINGERPRINT_PREFIX = "PowerBiTableros/v1\n";

/** Clave de comparación de un tipo: sin espacios a los lados y sin mayúsculas. */
function tipoKey(value: string): string {
  return value.trim().toLowerCase();
}

function parseId(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) && value >= 1 ? value : null;
  if (typeof value === "string" && /^\s*\d+\s*$/.test(value)) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
  }
  return null;
}

export function parseDashboardsJson(raw: string | null): ParseDashboardsResult {
  if (raw === null || raw.trim() === "") return { ok: true, items: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, message: "no es un JSON válido" };
  }
  if (!Array.isArray(parsed)) return { ok: false, message: "no es una lista de tableros" };
  const items: StoredDashboard[] = [];
  const ids = new Set<number>();
  const tipos = new Set<string>();
  for (let index = 0; index < parsed.length; index++) {
    const position = index + 1;
    const element = parsed[index] as unknown;
    if (element === null || typeof element !== "object" || Array.isArray(element)) {
      return { ok: false, message: `el elemento ${position} no es un tablero` };
    }
    const { id: rawId, tipo, url, ...extra } = element as Record<string, unknown>;
    if (typeof tipo !== "string" || tipo.trim() === "") return { ok: false, message: `el elemento ${position} no tiene tipo` };
    if (typeof url !== "string") return { ok: false, message: `el elemento ${position} no tiene url` };
    const id = parseId(rawId);
    if (id === null) return { ok: false, message: `el elemento ${position} no tiene un id válido` };
    if (ids.has(id)) return { ok: false, message: `el id ${id} está repetido` };
    const key = tipoKey(tipo);
    if (tipos.has(key)) return { ok: false, message: `el tipo ${tipo.trim()} está repetido` };
    ids.add(id);
    tipos.add(key);
    items.push({ id, tipo, url, extra });
  }
  return { ok: true, items };
}

/** SHA-256 hex de "PowerBiTableros/v1\n" + contenido. NULL y vacío dan la misma huella. */
export function dashboardsFingerprint(raw: string | null): string {
  return createHash("sha256").update(`${FINGERPRINT_PREFIX}${raw ?? ""}`, "utf8").digest("hex");
}

export function serializeDashboards(items: StoredDashboard[]): string {
  return JSON.stringify(items.map((item) => ({ id: item.id, tipo: item.tipo, url: item.url, ...item.extra })));
}

export function mergeDashboards(
  items: StoredDashboard[],
  additions: Array<{ jsonType: string; url: string }>,
  typeOrder: string[],
): MergeDashboardsResult {
  const orderBefore = items.map((item) => item.tipo);
  const working: StoredDashboard[] = items.map((item) => ({ ...item, extra: { ...item.extra } }));
  const actions: DashboardMergeAction[] = [];

  for (const addition of additions) {
    const existing = working.find((item) => tipoKey(item.tipo) === tipoKey(addition.jsonType));
    if (existing) {
      existing.url = addition.url;
      actions.push({ tipo: addition.jsonType, action: "replaced" });
    } else {
      const id = working.reduce((max, item) => Math.max(max, item.id), 0) + 1;
      working.push({ id, tipo: addition.jsonType, url: addition.url, extra: {} });
      actions.push({ tipo: addition.jsonType, action: "added" });
    }
  }

  const rank = new Map<string, number>();
  typeOrder.forEach((tipo, index) => {
    const key = tipoKey(tipo);
    if (!rank.has(key)) rank.set(key, index);
  });
  const ordered = working
    .map((item, index) => ({ item, index, rank: rank.get(tipoKey(item.tipo)) ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => (a.rank === b.rank ? a.index - b.index : a.rank - b.rank))
    .map(({ item }) => item);

  return {
    items: ordered,
    json: serializeDashboards(ordered),
    actions,
    orderBefore,
    orderAfter: ordered.map((item) => item.tipo),
  };
}

/** NIT con puntos de miles y "-dígito" si hay dígito de verificación. Sin decimales. */
export function formatNit(nit: string | number | null, digit: string | null): string {
  if (nit === null || nit === undefined) return "";
  let integer: string;
  if (typeof nit === "number") {
    if (!Number.isFinite(nit)) return "";
    integer = Math.trunc(Math.abs(nit)).toFixed(0);
  } else {
    integer = nit.trim().split(/[.,]/)[0].replace(/\D/g, "");
  }
  integer = integer.replace(/^0+(?=\d)/, "");
  if (integer === "") return "";
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const check = digit === null || digit === undefined ? "" : String(digit).trim();
  return check ? `${grouped}-${check}` : grouped;
}
