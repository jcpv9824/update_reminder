export function configuredPortalEnvironment(env: NodeJS.ProcessEnv = process.env): "qa" | "production" {
  const environment = env.PORTAL_SAG_ENVIRONMENT?.trim().toLowerCase();
  if (environment === "production" || environment === "qa") return environment;
  throw new Error("PORTAL_SAG_ENVIRONMENT debe ser production o qa.");
}
