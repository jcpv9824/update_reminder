import { api } from "../../api/client";
import type { Point, TemplateEnvironment, TemplateEnvironmentPolicy, TemplateSummary, VersionSummary } from "./types";

export const templateEnvironments = [
  ["test", "Pruebas"],
  ["production", "Producción"],
  ["demo", "Demostración"],
] as const;
export const templateEnvironmentLabel = (value: TemplateEnvironment) =>
  templateEnvironments.find(([id]) => id === value)?.[1] ?? "—";

export const templateEnvironmentPolicyLabel = (policy: TemplateEnvironmentPolicy) =>
  policy.environmentMode === "fixed" ? `${templateEnvironmentLabel(policy.environment)} (fijo)`
    : policy.environmentMode === "ask" ? "Se escoge al crear" : "Sin ambiente";

export type AuthoredTemplate = TemplateSummary & TemplateEnvironmentPolicy & {
  updatedAt: string;
  rowVersion: string;
};
export type AuthoredVersion = VersionSummary & { publishedAt: string | null; publishedByName: string | null };
export type AuthoredTemplateDetail = AuthoredTemplate & { currentPoints: Point[]; versions: AuthoredVersion[] };
export type TemplateDefinition = TemplateEnvironmentPolicy & {
  name: string;
  points: { title: string; detail: string | null }[];
};
export type TemplateActivity = { id: string; action: string; createdAt: string; actorName: string | null };

const base = "/configuration/checklist-templates";
const resource = (id: string) => `${base}/${encodeURIComponent(id)}`;
export const templateAuthoringApi = {
  list: () => api.get<{ items: AuthoredTemplate[] }>(base),
  detail: (id: string) => api.get<AuthoredTemplateDetail>(resource(id)),
  create: (body: TemplateDefinition) => api.post<AuthoredTemplate>(base, body),
  update: (id: string, body: TemplateDefinition & { rowVersion: string }) => api.put<AuthoredTemplate>(resource(id), body),
  history: (id: string) => api.get<{ items: TemplateActivity[] }>(`${resource(id)}/history`),
};

export const templateDate = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleDateString("es-CO", { timeZone: "America/Bogota", day: "2-digit", month: "2-digit", year: "numeric" }) : "—";
