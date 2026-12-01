import { z } from "zod";
import { consumeRateLimit } from "./rateLimit";
import type { ClaimedEmail } from "./emailOutboxSqlRepository";

export function qaEmailIsolated(): boolean {
  return process.env.PORTAL_SAG_ENVIRONMENT?.trim().toLowerCase() === "qa";
}

export function qaEmailUtcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function qaTestEnvelope() {
  if (!qaEmailIsolated() || process.env.QA_EMAIL_EXTERNAL_TEST_ENABLED !== "true") return null;
  const recipient = z.string().max(254).email().safeParse(process.env.QA_EMAIL_TEST_RECIPIENT?.trim());
  if (!recipient.success) return null;
  const text = "Mensaje sintético para comprobar la entrega de correo desde QA. No contiene datos del Portal.";
  return { to: recipient.data.toLowerCase(), subject: "[QA] Prueba de correo de Portal SAG Web", text, html: `<p>${text}</p>` };
}

type QaClaim = Readonly<Omit<ClaimedEmail, "notificationKey" | "sourceId" | "taskId" | "subject" | "recipients">> & {
  readonly recipients: ReadonlyArray<Readonly<ClaimedEmail["recipients"][number]>>;
};

export function qaTestClaimMatches(claim: QaClaim, day = qaEmailUtcDay()): boolean {
  const envelope = qaTestEnvelope();
  return !!envelope && claim.type === "test_email" && claim.entityType === "settings" && claim.entityId === "email-alerts"
    && claim.attemptNo === 1 && claim.metadata.qaManualTestDate === day && claim.recipients.length === 1
    && claim.recipients[0].type === "to" && claim.recipients[0].email === envelope.to;
}

export async function reserveQaEmailQuota(stage: "queue" | "deliver", now = new Date()): Promise<boolean> {
  const decision = await consumeRateLimit({
    scope: stage === "queue" ? "qa_email_queue" : "qa_email_deliver",
    keyType: "identity",
    key: qaEmailUtcDay(now),
    nowMs: now.getTime(),
    policy: { maxAttempts: 3, windowSeconds: 86_400, blockSeconds: 86_400 },
  });
  return decision.allowed;
}
