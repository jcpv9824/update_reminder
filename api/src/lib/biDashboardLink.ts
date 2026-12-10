import { request as httpsRequest } from "node:https";
import type { LinkCheckResponse, LinkVerifier } from "./biDashboardContract";
import { createGuardedLookup, hostMatchesAllowList, resolveHost, type HostResolver } from "./outboundGuard";

/*
  Tableros BI — enlace de publicación de Power BI (ESPEC §5).

  normalizeDashboardUrl es la misma regla que usa la pantalla
  (frontend/src/pages/tablerosBi/dashboardLink.ts) y se aplica SIEMPRE en el
  API antes de escribir. La verificación contra Power BI es solo informativa:
  únicamente a api.powerbi.com y *.analysis.windows.net, solo IP públicas,
  sin redirecciones y con tiempo límite.
*/

export const LINK_MESSAGES = {
  empty: "Pegue el enlace del tablero.",
  https: "El enlace debe empezar por https://",
  host: "No es un enlace de Power BI.",
  edit: "Parece el enlace de EDICIÓN del informe. Use el enlace de publicación (el que contiene /view?r=).",
  r: "Le falta el código del informe (r=...).",
  quote: "El enlace no puede tener comillas simples.",
  chars: "El enlace tiene caracteres no permitidos. Cópielo de nuevo desde Power BI.",
} as const;

const VERIFY_MESSAGES = {
  valid: "Enlace válido.",
  notReachable: "Este enlace no abre ningún tablero. Revise que esté publicado.",
  unknown: "No se pudo verificar el enlace con Power BI. Revise la vista previa.",
  unreadableKey: "No se pudo leer el código del enlace para verificarlo.",
} as const;

const INVISIBLE = /[​-‍﻿⁠]/g;
const EDGE_CHARS = new Set(["\"", "'", "“", "”", "‘", "’", "<", ">", "«", "»"]);

/** ESPEC §16.2: todo lo que no sea A-Za-z0-9-._~:/?#[]@!$&()*+,;=% (la comilla simple se trata aparte). */
const DISALLOWED_URL_CHAR = /[^A-Za-z0-9\-._~:/?#[\]@!$&()*+,;=%']/;
/** v1.3: los mismos caracteres escritos como %xx (" ' < > \ `) tampoco: el ERP podría decodificarlos. */
const DISALLOWED_ESCAPE = /%(22|27|3c|3e|5c|60)/i;

function cleanLink(raw: string): string {
  let value = String(raw ?? "").replace(INVISIBLE, "").replace(/ /g, " ").trim();
  // Como Python strip(): quita comillas y signos de los extremos hasta que no quede ninguno.
  for (;;) {
    let start = 0;
    let end = value.length;
    while (start < end && (EDGE_CHARS.has(value[start]) || /\s/.test(value[start]))) start++;
    while (end > start && (EDGE_CHARS.has(value[end - 1]) || /\s/.test(value[end - 1]))) end--;
    const next = value.slice(start, end);
    if (next === value) break;
    value = next;
  }
  return value.replace(/\s+/g, "");
}

/** Texto del parámetro r tal como viene en el enlace (sin convertir «+» en espacio). */
function rawQueryParam(url: string, name: string): string | null {
  const queryStart = url.indexOf("?");
  if (queryStart < 0) return null;
  const hash = url.indexOf("#", queryStart);
  const query = url.slice(queryStart + 1, hash < 0 ? undefined : hash);
  for (const part of query.split("&")) {
    const equals = part.indexOf("=");
    const key = equals < 0 ? part : part.slice(0, equals);
    if (key.toLowerCase() !== name) continue;
    const value = equals < 0 ? "" : part.slice(equals + 1);
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

export function normalizeDashboardUrl(raw: string): { url: string; error: string | null } {
  let url = cleanLink(raw);
  if (url === "") return { url, error: LINK_MESSAGES.empty };
  if (url.slice(0, 7).toLowerCase() === "http://") url = `https://${url.slice(7)}`;
  if (url.slice(0, 8).toLowerCase() !== "https://") return { url, error: LINK_MESSAGES.https };

  // §16.2 (M1): solo caracteres de URL. La comilla simple conserva su mensaje propio (al final).
  const hasQuote = url.includes("'");
  if (!hasQuote && (DISALLOWED_URL_CHAR.test(url) || DISALLOWED_ESCAPE.test(url))) return { url, error: LINK_MESSAGES.chars };

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, error: LINK_MESSAGES.host };
  }
  // Sin usuario, contraseña ni puerto explícito.
  const authority = url.slice(8).split(/[/?#]/)[0];
  if (authority.includes("@") || authority.includes(":") || parsed.username || parsed.password || parsed.port) {
    return { url, error: LINK_MESSAGES.host };
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "powerbi.com" && !host.endsWith(".powerbi.com")) return { url, error: LINK_MESSAGES.host };
  if (!/^[a-z0-9.-]+$/.test(host) || host.includes("..")) return { url, error: LINK_MESSAGES.host };

  // Ruta y parámetros sin el fragmento #: nunca cuenta lo que venga después de #.
  const href = parsed.href;
  const beforeHash = href.split("#")[0];
  const hasQuery = beforeHash.includes("?");
  const path = parsed.pathname.toLowerCase();
  const isView = hasQuery && path.endsWith("/view");
  if (!isView && !(hasQuery && path.endsWith("/reportembed"))) return { url, error: LINK_MESSAGES.edit };
  if (isView && !(rawQueryParam(beforeHash, "r") ?? "")) return { url, error: LINK_MESSAGES.r };
  if (hasQuote) return { url, error: LINK_MESSAGES.quote };
  if (DISALLOWED_URL_CHAR.test(href) || DISALLOWED_ESCAPE.test(href)) return { url, error: LINK_MESSAGES.chars };
  return { url: href, error: null };
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** r = base64 (o base64url, con o sin relleno) de {"k":GUID,"t":GUID}. */
export function decodeResourceKey(url: string): { k: string; t: string } | null {
  const r = rawQueryParam(String(url ?? ""), "r");
  if (!r) return null;
  const compact = r.trim();
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) return null;
  try {
    const decoded = Buffer.from(compact.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, ""), "base64").toString("utf8");
    const value = JSON.parse(decoded) as unknown;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const { k, t } = value as Record<string, unknown>;
    if (typeof k !== "string" || typeof t !== "string" || !GUID.test(k) || !GUID.test(t)) return null;
    return { k, t };
  } catch {
    return null;
  }
}

export type FetchJson = (url: string, headers: Record<string, string>) => Promise<{ status: number; body: unknown }>;

const POWER_BI_HOSTS = ["api.powerbi.com", "*.analysis.windows.net"];
const MAX_RESPONSE_BYTES = 1_048_576;

/**
 * GET de producción: HTTPS con certificado validado, solo hosts de Power BI,
 * resolución filtrada a IP públicas (createGuardedLookup) en la conexión
 * misma, sin seguir redirecciones y con tiempo límite.
 */
export function createGuardedPowerBiFetch(options: { resolver?: HostResolver; timeoutMs?: number } = {}): FetchJson {
  const lookup = createGuardedLookup(options.resolver ?? resolveHost);
  const timeoutMs = options.timeoutMs ?? 5_000;
  return (url, headers) => new Promise((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    if (target.protocol !== "https:" || target.port !== "" || !hostMatchesAllowList(target.hostname, POWER_BI_HOSTS)) {
      reject(new Error("Destino no permitido."));
      return;
    }
    const request = httpsRequest({
      protocol: "https:",
      hostname: target.hostname,
      port: 443,
      path: `${target.pathname}${target.search}`,
      method: "GET",
      headers: { Accept: "application/json", ...headers },
      lookup: lookup as never,
      timeout: timeoutMs,
    }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          request.destroy(new Error("Respuesta demasiado grande."));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let body: unknown = null;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = null;
        }
        resolve({ status: response.statusCode ?? 0, body });
      });
      response.on("error", reject);
    });
    request.on("timeout", () => request.destroy(new Error("Tiempo agotado.")));
    request.on("error", reject);
    request.end();
  });
}

/** FixedClusterUri válido → host del API (-redirect. → -api.). Cualquier otra cosa → null. */
function apiHostFromCluster(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || parsed.port !== "" || parsed.username || parsed.password) return null;
  if (!host.endsWith(".analysis.windows.net") || !/^[a-z0-9.-]+$/.test(host)) return null;
  return host.replace("-redirect.", "-api.");
}

class VerificationTimeout extends Error {}

export function createPowerBiLinkVerifier(deps: { fetchJson?: FetchJson; timeoutMs?: number } = {}): LinkVerifier {
  const timeoutMs = deps.timeoutMs ?? 5_000;
  const fetchJson = deps.fetchJson ?? createGuardedPowerBiFetch({ timeoutMs });

  return async (rawUrl) => {
    const normalized = normalizeDashboardUrl(rawUrl);
    if (normalized.error) {
      return { normalizedUrl: normalized.url, formatOk: false, message: normalized.error, reachable: "unknown" };
    }
    const normalizedUrl = normalized.url;
    const key = decodeResourceKey(normalizedUrl);
    if (!key) return { normalizedUrl, formatOk: true, reachable: "unknown", message: VERIFY_MESSAGES.unreadableKey };
    const unknown: LinkCheckResponse = { normalizedUrl, formatOk: true, reachable: "unknown", message: VERIFY_MESSAGES.unknown };

    const verify = async (): Promise<LinkCheckResponse> => {
      const cluster = await fetchJson(`https://api.powerbi.com/public/routing/cluster/${key.t}`, { Accept: "application/json" });
      if (cluster.status !== 200) return unknown;
      const apiHost = apiHostFromCluster((cluster.body as { FixedClusterUri?: unknown } | null)?.FixedClusterUri);
      if (!apiHost) return unknown;
      const report = await fetchJson(
        `https://${apiHost}/public/reports/${key.k}/modelsAndExploration?preferReadOnlySession=true`,
        { Accept: "application/json", "X-PowerBI-ResourceKey": key.k },
      );
      if (report.status === 200) {
        const body = report.body as { exploration?: { report?: { displayName?: unknown } }; models?: Array<{ displayName?: unknown }> } | null;
        const candidates = [body?.exploration?.report?.displayName, Array.isArray(body?.models) ? body?.models?.[0]?.displayName : undefined];
        const reportName = candidates.find((name): name is string => typeof name === "string" && name.trim() !== "");
        return { normalizedUrl, formatOk: true, message: VERIFY_MESSAGES.valid, ...(reportName ? { reportName: reportName.trim() } : {}), reachable: true };
      }
      if (report.status === 401 || report.status === 403 || report.status === 404) {
        return { normalizedUrl, formatOk: true, reachable: false, message: VERIFY_MESSAGES.notReachable };
      }
      return unknown;
    };

    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        verify(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new VerificationTimeout()), timeoutMs); }),
      ]);
    } catch {
      return unknown;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
