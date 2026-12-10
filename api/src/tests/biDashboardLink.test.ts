import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createPowerBiLinkVerifier, decodeResourceKey, normalizeDashboardUrl } from "../lib/biDashboardLink";

/*
  Tableros BI — enlace (ESPEC §5). CA-06 y CA-17.
  La tabla de casos de normalizeDashboardUrl vive en docs/tableros-bi/url-cases.json para que el
  frontend (dashboardLink.ts) pruebe exactamente los mismos casos. Sin red real: fetchJson falso.
*/

const readDoc = (file: string) => readFileSync(new URL(`../../../docs/tableros-bi/${file}`, import.meta.url), "utf8");

type UrlCase = { name: string; input: string; url: string | null; error: string | null };
const URL_CASES: UrlCase[] = (JSON.parse(readDoc("url-cases.json")) as { cases: UrlCase[] }).cases;
const examples = JSON.parse(readDoc("contract-examples.json"));

const MESSAGES = {
  empty: "Pegue el enlace del tablero.",
  https: "El enlace debe empezar por https://",
  host: "No es un enlace de Power BI.",
  edit: "Parece el enlace de EDICIÓN del informe. Use el enlace de publicación (el que contiene /view?r=).",
  r: "Le falta el código del informe (r=...).",
  quote: "El enlace no puede tener comillas simples.",
  // ESPEC §16.2 (v1.2, hallazgo M1)
  chars: "El enlace tiene caracteres no permitidos. Cópielo de nuevo desde Power BI.",
};
const VALID = "Enlace válido.";
const NOT_REACHABLE = "Este enlace no abre ningún tablero. Revise que esté publicado.";
const UNKNOWN = "No se pudo verificar el enlace con Power BI. Revise la vista previa.";
const UNREADABLE_KEY = "No se pudo leer el código del enlace para verificarlo.";

const K = "11111111-1111-1111-1111-111111111111";
const T = "22222222-2222-2222-2222-222222222222";
/** Enlace de los ejemplos del contrato: r = base64({"k":K,"t":T}). */
const VIEW_URL: string = examples.linkCheckValid.normalizedUrl;
const viewUrl = (r: string) => `https://app.powerbi.com/view?r=${r}`;
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");
const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

describe("CA-06 normalizeDashboardUrl: tabla de casos compartida con el frontend", () => {
  it("la tabla tiene al menos 12 casos y cubre cada mensaje de la ESPEC §5", () => {
    expect(URL_CASES.length).toBeGreaterThanOrEqual(12);
    for (const message of Object.values(MESSAGES)) {
      expect(URL_CASES.some((item) => item.error === message)).toBe(true);
    }
    expect(URL_CASES.filter((item) => item.error === null).length).toBeGreaterThanOrEqual(6);
    for (const item of URL_CASES) if (item.error === null) expect(typeof item.url).toBe("string");
  });

  it.each(URL_CASES.map((item) => [item.name, item] as const))("%s", (_name, item) => {
    const result = normalizeDashboardUrl(item.input);
    expect(result.error).toBe(item.error);
    if (item.url !== null) expect(result.url).toBe(item.url);
  });

  it("M1 (§16.2) la tabla incluye los casos de seguridad y de parsed.href", () => {
    const m1 = URL_CASES.filter((item) => item.name.startsWith("M1 "));
    expect(m1.length).toBeGreaterThanOrEqual(20);
    expect(m1.filter((item) => item.error === MESSAGES.chars).length).toBeGreaterThanOrEqual(12);
    expect(m1.some((item) => item.error === null && item.url !== null && item.url !== item.input)).toBe(true);
  });

  it("M1 (§16.2) ningún enlace aceptado trae caracteres fuera del conjunto permitido y el valor es parsed.href", () => {
    const inputs = [...URL_CASES.map((item) => item.input), "https://APP.PowerBI.com/a/../view?r=abc"];
    for (const input of inputs) {
      const result = normalizeDashboardUrl(input);
      if (result.error !== null) continue;
      expect(result.url).toMatch(/^[A-Za-z0-9\-._~:/?#[\]@!$&()*+,;=%]+$/);
      expect(result.url).toBe(new URL(result.url).href);
      const parsed = new URL(result.url);
      expect(parsed.username + parsed.password + parsed.port).toBe("");
    }
  });

  it("es idempotente: normalizar un enlace ya normalizado no lo cambia", () => {
    for (const item of URL_CASES.filter((entry) => entry.error === null && entry.url !== null)) {
      expect(normalizeDashboardUrl(item.url!)).toEqual({ url: item.url, error: null });
    }
  });
});

describe("decodeResourceKey", () => {
  it("lee k y t del enlace de los ejemplos del contrato", () => {
    expect(decodeResourceKey(VIEW_URL)).toEqual({ k: K, t: T });
  });

  it("acepta base64 con relleno, sin relleno y base64url", () => {
    const padded = b64({ k: K, t: T });
    expect(padded.endsWith("=")).toBe(false); // el del contrato no necesita relleno; se fuerza uno que sí
    const needsPadding = { k: K, t: T, x: "a" };
    const withPadding = b64(needsPadding);
    expect(withPadding).toMatch(/=$/);
    expect(decodeResourceKey(viewUrl(withPadding))).toEqual({ k: K, t: T });
    expect(decodeResourceKey(viewUrl(withPadding.replace(/=+$/, "")))).toEqual({ k: K, t: T });
    // "?~>" produce '/' y '+' en base64 estándar: en base64url son '_' y '-'.
    const urlSafe = b64url({ k: K, t: T, x: "?~>?~>" });
    expect(urlSafe).toMatch(/[-_]/);
    expect(decodeResourceKey(viewUrl(urlSafe))).toEqual({ k: K, t: T });
  });

  it("acepta la forma real de Power BI con la propiedad c", () => {
    expect(decodeResourceKey(viewUrl(b64({ k: K, t: T, c: 4 })))).toEqual({ k: K, t: T });
  });

  it.each([
    ["r que no es base64 de JSON", viewUrl("esto-no-es-json")],
    ["JSON que no es objeto", viewUrl(b64([K, T]))],
    ["falta t", viewUrl(b64({ k: K }))],
    ["falta k", viewUrl(b64({ t: T }))],
    ["k no es GUID", viewUrl(b64({ k: "abc", t: T }))],
    ["t no es GUID", viewUrl(b64({ k: K, t: "22222222-2222" }))],
    ["k no es texto", viewUrl(b64({ k: 1, t: T }))],
    ["enlace sin r", "https://app.powerbi.com/reportEmbed?reportId=5b6f6e1a-0000-4000-8000-000000000000"],
  ])("devuelve null: %s", (_name, url) => {
    expect(decodeResourceKey(url)).toBeNull();
  });
});

type FetchCall = { url: string; headers: Record<string, string> };
function fakeFetch(responses: Record<string, { status: number; body: unknown } | "throw" | "hang">) {
  const calls: FetchCall[] = [];
  const fetchJson = vi.fn(async (url: string, headers: Record<string, string>) => {
    calls.push({ url, headers });
    const key = Object.keys(responses).find((prefix) => url.startsWith(prefix));
    const response = key ? responses[key] : { status: 404, body: null };
    if (response === "throw") throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    if (response === "hang") return new Promise<{ status: number; body: unknown }>(() => undefined);
    return response;
  });
  return { fetchJson, calls };
}

const CLUSTER_URL = `https://api.powerbi.com/public/routing/cluster/${T}`;
const REDIRECT_CLUSTER = "https://wabi-south-central-us-redirect.analysis.windows.net/";
const API_HOST = "https://wabi-south-central-us-api.analysis.windows.net";
const REPORT_URL = `${API_HOST}/public/reports/${K}/modelsAndExploration?preferReadOnlySession=true`;
const cluster = (uri: unknown = REDIRECT_CLUSTER) => ({ status: 200, body: { FixedClusterUri: uri } });

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(headers ?? {}).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : headers[key];
}

describe("CA-17 createPowerBiLinkVerifier (fetchJson falso, sin red)", () => {
  it("200 con nombre del informe → reachable:true, con la forma exacta del ejemplo del contrato", async () => {
    const { fetchJson, calls } = fakeFetch({
      [CLUSTER_URL]: cluster(),
      [REPORT_URL]: { status: 200, body: { exploration: { report: { displayName: "Tablero Demo" } }, models: [{ displayName: "Modelo" }] } },
    });
    const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(VIEW_URL);
    expect(result).toEqual(examples.linkCheckValid);
    expect(calls.map((call) => call.url)).toEqual([CLUSTER_URL, REPORT_URL]);
    expect(headerValue(calls[1].headers, "X-PowerBI-ResourceKey")).toBe(K);
  });

  it("verifica el enlace ya normalizado (http, espacios) y lo devuelve normalizado", async () => {
    const { fetchJson } = fakeFetch({ [CLUSTER_URL]: cluster(), [REPORT_URL]: { status: 200, body: { exploration: { report: { displayName: "Tablero Demo" } } } } });
    const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(`  ${VIEW_URL.replace("https://", "http://")} `);
    expect(result.normalizedUrl).toBe(VIEW_URL);
    expect(result.reachable).toBe(true);
  });

  it("200 sin exploration usa models[0].displayName", async () => {
    const { fetchJson } = fakeFetch({ [CLUSTER_URL]: cluster(), [REPORT_URL]: { status: 200, body: { models: [{ displayName: "Ventas 2026" }] } } });
    const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(VIEW_URL);
    expect(result).toMatchObject({ formatOk: true, reachable: true, reportName: "Ventas 2026", message: VALID });
  });

  it("200 sin ningún nombre → reachable:true y sin reportName", async () => {
    const { fetchJson } = fakeFetch({ [CLUSTER_URL]: cluster(), [REPORT_URL]: { status: 200, body: {} } });
    const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(VIEW_URL);
    expect(result).toMatchObject({ normalizedUrl: VIEW_URL, formatOk: true, reachable: true, message: VALID });
    expect(result.reportName).toBeUndefined();
  });

  it.each([401, 403, 404])("%s → reachable:false", async (status) => {
    const { fetchJson } = fakeFetch({ [CLUSTER_URL]: cluster(), [REPORT_URL]: { status, body: null } });
    const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(VIEW_URL);
    expect(result).toEqual({ normalizedUrl: VIEW_URL, formatOk: true, reachable: false, message: NOT_REACHABLE });
  });

  it.each([500, 502, 429, 301])("%s → reachable:\"unknown\"", async (status) => {
    const { fetchJson } = fakeFetch({ [CLUSTER_URL]: cluster(), [REPORT_URL]: { status, body: null } });
    const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(VIEW_URL);
    expect(result).toEqual({ normalizedUrl: VIEW_URL, formatOk: true, reachable: "unknown", message: UNKNOWN });
  });

  it("error de red → reachable:\"unknown\"", async () => {
    const { fetchJson } = fakeFetch({ [CLUSTER_URL]: cluster(), [REPORT_URL]: "throw" });
    const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(VIEW_URL);
    expect(result).toMatchObject({ formatOk: true, reachable: "unknown", message: UNKNOWN });
  });

  it("el routing del clúster falla → reachable:\"unknown\" sin pedir el informe", async () => {
    for (const response of [{ status: 500, body: null }, "throw" as const, { status: 200, body: {} }]) {
      const { fetchJson, calls } = fakeFetch({ [CLUSTER_URL]: response });
      const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(VIEW_URL);
      expect(result).toMatchObject({ formatOk: true, reachable: "unknown", message: UNKNOWN });
      expect(calls.map((call) => call.url)).toEqual([CLUSTER_URL]);
    }
  });

  it("más lento que timeoutMs → reachable:\"unknown\"", async () => {
    const { fetchJson } = fakeFetch({ [CLUSTER_URL]: cluster(), [REPORT_URL]: "hang" });
    const started = Date.now();
    const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 50 })(VIEW_URL);
    expect(result).toMatchObject({ formatOk: true, reachable: "unknown", message: UNKNOWN });
    expect(Date.now() - started).toBeLessThan(1500);
  }, 3000);

  it("el clúster que no responde también cuenta para el tiempo límite", async () => {
    const { fetchJson } = fakeFetch({ [CLUSTER_URL]: "hang" });
    const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 50 })(VIEW_URL);
    expect(result).toMatchObject({ formatOk: true, reachable: "unknown", message: UNKNOWN });
  }, 3000);

  it("llave ilegible → formatOk:true, reachable:\"unknown\" y sin red", async () => {
    const { fetchJson } = fakeFetch({});
    const url = viewUrl("esto-no-es-json");
    const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(url);
    expect(result).toEqual({ normalizedUrl: url, formatOk: true, reachable: "unknown", message: UNREADABLE_KEY });
    expect(fetchJson).not.toHaveBeenCalled();
  });

  it("formato malo → formatOk:false sin ninguna llamada de red (ejemplo del contrato)", async () => {
    const { fetchJson } = fakeFetch({});
    const verify = createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 });
    expect(await verify(examples.linkCheckBadFormat.normalizedUrl)).toEqual(examples.linkCheckBadFormat);
    for (const item of URL_CASES.filter((entry) => entry.error !== null)) {
      const result = await verify(item.input);
      expect(result).toMatchObject({ formatOk: false, reachable: "unknown", message: item.error });
    }
    expect(fetchJson).not.toHaveBeenCalled();
  });

  it.each([
    ["host fuera de *.analysis.windows.net", "https://evil.example.com/"],
    ["dominio que imita analysis.windows.net", "https://wabi-redirect.analysis.windows.net.evil.example/"],
    ["sin https", "http://wabi-west-us-redirect.analysis.windows.net/"],
    ["dominio raíz sin subdominio", "https://analysis.windows.net/"],
    ["no es texto", 42],
  ])("FixedClusterUri inválido (%s) → \"unknown\" y no se llama a ese host", async (_name, uri) => {
    const { fetchJson, calls } = fakeFetch({ [CLUSTER_URL]: cluster(uri) });
    const result = await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(VIEW_URL);
    expect(result).toMatchObject({ formatOk: true, reachable: "unknown", message: UNKNOWN });
    expect(calls.map((call) => call.url)).toEqual([CLUSTER_URL]);
  });

  it("cambia -redirect. por -api. en el host del clúster", async () => {
    const { fetchJson, calls } = fakeFetch({ [CLUSTER_URL]: cluster("https://wabi-west-europe-d-primary-redirect.analysis.windows.net/") });
    await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(VIEW_URL);
    expect(calls[1].url).toBe(`https://wabi-west-europe-d-primary-api.analysis.windows.net/public/reports/${K}/modelsAndExploration?preferReadOnlySession=true`);
  });

  it("si el host no tiene -redirect. lo usa tal cual", async () => {
    const { fetchJson, calls } = fakeFetch({ [CLUSTER_URL]: cluster("https://wabi-brazil-south.analysis.windows.net/") });
    await createPowerBiLinkVerifier({ fetchJson, timeoutMs: 1000 })(VIEW_URL);
    expect(calls[1].url).toBe(`https://wabi-brazil-south.analysis.windows.net/public/reports/${K}/modelsAndExploration?preferReadOnlySession=true`);
  });
});
