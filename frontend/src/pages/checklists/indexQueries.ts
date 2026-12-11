import { checklistsApi } from "./api";
import { templateAuthoringApi } from "./templateAuthoringApi";

export const checklistListFilters = { status: "", q: "", page: 1, environment: "", ownerId: "" };
const checklistStates = new Set(["", "in_progress", "ready", "completed"]);

export function initialChecklistFilters(userId: string, showAll: boolean) {
  let status = "";
  if (!showAll) {
    try { status = localStorage.getItem(`portal.checklists.tab.${userId}`) ?? ""; } catch { /* unavailable */ }
  }
  return { ...checklistListFilters, status: checklistStates.has(status) ? status : "" };
}

export function checklistIndexQuery(key: readonly unknown[], filters: typeof checklistListFilters) {
  return { queryKey: [...key, "list", filters], queryFn: () => checklistsApi.list(filters), staleTime: 15_000 };
}

export function templateIndexQuery(key: readonly unknown[]) {
  return { queryKey: [...key, "list"], queryFn: templateAuthoringApi.list, staleTime: 30_000 };
}
