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
} as const;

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
  if (!url) return { url, error: DASHBOARD_URL_MESSAGES.empty };

  if (/^http:\/\//i.test(url)) url = `https://${url.slice("http://".length)}`;
  if (!/^https:\/\//i.test(url)) return { url, error: DASHBOARD_URL_MESSAGES.https };

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, error: DASHBOARD_URL_MESSAGES.notPowerBi };
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "powerbi.com" && !host.endsWith(".powerbi.com")) return { url, error: DASHBOARD_URL_MESSAGES.notPowerBi };

  // Solo la parte después del servidor (ruta y parámetros), sin mayúsculas.
  const authorityEnd = url.slice(8).search(/[/?#]/);
  const rest = (authorityEnd < 0 ? "" : url.slice(8 + authorityEnd)).toLowerCase();
  const isView = rest.includes("/view?");
  if (!isView && !rest.includes("/reportembed?")) return { url, error: DASHBOARD_URL_MESSAGES.edit };
  if (isView && !(rawQueryParam(url, "r") ?? "")) return { url, error: DASHBOARD_URL_MESSAGES.missingR };

  if (url.includes("'")) return { url, error: DASHBOARD_URL_MESSAGES.singleQuote };
  return { url, error: null };
}
