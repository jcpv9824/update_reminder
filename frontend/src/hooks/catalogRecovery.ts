// Releer la publicación, nunca iniciar una importación ni ignorar una denegación.
export function catalogRecovery(status: string, updates: number, incomplete: boolean, total?: number) {
  if (status !== "success" || !incomplete || total !== 0) return false;
  return updates === 1 ? 45_000 : updates === 2 ? 90_000 : false;
}
