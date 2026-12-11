/*
  Revisión del enlace de un tablero de Power BI (ESPEC §5 y §15.3).
  Copia de normalizeDashboardUrl de api/src/lib/biDashboardLink.ts: misma tabla de
  casos (docs/tableros-bi/url-cases.json). El API vuelve a validar siempre.
*/

export type DashboardUrlResult = { url: string; error: string | null };

const INVISIBLES = /[​-‍﻿⁠]/g;
const EDGE_CHARS = "\"'“”‘’<>«»";

export const DASHBOARD_URL_MESSAGES = {
  empty: "Pegue el enlace del tablero.",
  https: "El enlace debe empezar por https://",
  notPowerBi: "No es un enlace de Power BI.",
  edit: "Parece el enlace de EDICIÓN del informe. Use el enlace de publicación (el que contiene /view?r=).",
  missingR: "Le falta el código del informe (r=...).",
  singleQuote: "El enlace no puede tener comillas simples.",
  chars: "El enlace tiene caracteres no permitidos. Cópielo de nuevo desde Power BI.",
} as const;

/** ESPEC §16.2: todo lo que no sea A-Za-z0-9-._~:/?#[]@!$&()*+,;=% (la comilla simple se trata aparte). */
const DISALLOWED_URL_CHAR = /[^A-Za-z0-9\-._~:/?#[\]@!$&()*+,;=%']/;
/** v1.3: los mismos caracteres escritos como %xx (" ' < > \ `) tampoco: el ERP podría decodificarlos. */
const DISALLOWED_ESCAPE = /%(22|27|3c|3e|5c|60)/i;

function cleanLink(raw: string): string {
  // Paso 1: invisibles fuera, NBSP→espacio, sin espacios (de los extremos ni internos)
  // y sin comillas, <> ni «» en los extremos, repitiendo hasta que no quede ninguna.
  let value = (raw ?? "").replace(INVISIBLES, "").replace(/ /g, " ").replace(/\s+/g, "");
  let start = 0;
  let end = value.length;
  while (start < end && EDGE_CHARS.includes(value[start])) start += 1;
  while (end > start && EDGE_CHARS.includes(value[end - 1])) end -= 1;
  value = value.slice(start, end);
  return value;
}

/** Texto del parámetro tal como viene en el enlace (sin convertir «+» en espacio). */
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

export function normalizeDashboardUrl(raw: string): DashboardUrlResult {
  let url = cleanLink(raw);
  if (url === "") return { url, error: DASHBOARD_URL_MESSAGES.empty };
  if (url.slice(0, 7).toLowerCase() === "http://") url = `https://${url.slice(7)}`;
  if (url.slice(0, 8).toLowerCase() !== "https://") return { url, error: DASHBOARD_URL_MESSAGES.https };

  // §16.2 (M1): solo caracteres de URL. La comilla simple conserva su mensaje propio (al final).
  const hasQuote = url.includes("'");
  if (!hasQuote && (DISALLOWED_URL_CHAR.test(url) || DISALLOWED_ESCAPE.test(url))) return { url, error: DASHBOARD_URL_MESSAGES.chars };

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, error: DASHBOARD_URL_MESSAGES.notPowerBi };
  }
  // Sin usuario, contraseña ni puerto explícito.
  const authority = url.slice(8).split(/[/?#]/)[0];
  if (authority.includes("@") || authority.includes(":") || parsed.username || parsed.password || parsed.port) {
    return { url, error: DASHBOARD_URL_MESSAGES.notPowerBi };
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "powerbi.com" && !host.endsWith(".powerbi.com")) return { url, error: DASHBOARD_URL_MESSAGES.notPowerBi };
  if (!/^[a-z0-9.-]+$/.test(host) || host.includes("..")) return { url, error: DASHBOARD_URL_MESSAGES.notPowerBi };

  // Ruta y parámetros sin el fragmento #: nunca cuenta lo que venga después de #.
  const href = parsed.href;
  const beforeHash = href.split("#")[0];
  const hasQuery = beforeHash.includes("?");
  const path = parsed.pathname.toLowerCase();
  const isView = hasQuery && path.endsWith("/view");
  if (!isView && !(hasQuery && path.endsWith("/reportembed"))) return { url, error: DASHBOARD_URL_MESSAGES.edit };
  if (isView && !(rawQueryParam(beforeHash, "r") ?? "")) return { url, error: DASHBOARD_URL_MESSAGES.missingR };
  if (hasQuote) return { url, error: DASHBOARD_URL_MESSAGES.singleQuote };
  if (DISALLOWED_URL_CHAR.test(href) || DISALLOWED_ESCAPE.test(href)) return { url, error: DASHBOARD_URL_MESSAGES.chars };
  return { url: href, error: null };
}
