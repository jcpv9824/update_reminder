import type { HttpRequest, HttpResponseInit } from "@azure/functions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaimedEmail } from "../lib/emailOutboxSqlRepository";
import type { EmailAlertsSettings } from "../types/models";

const fake = vi.hoisted(() => ({
  route: undefined as ((req: HttpRequest) => Promise<HttpResponseInit>) | undefined,
  claim: vi.fn(), renew: vi.fn(), complete: vi.fn(), suppress: vi.fn(), sendMail: vi.fn(), transport: vi.fn(),
  password: vi.fn(), token: vi.fn(), enqueue: vi.fn(), cap: vi.fn(), permission: vi.fn(),
}));
const settings = { emailProvider: "smtp", smtpHost: "smtp.example.test", smtpPort: 465, smtpUser: "qa",
  emailFrom: "sender@example.test" } as EmailAlertsSettings;
vi.mock("@azure/functions", () => ({
  app: {
    http: (name: string, options: { handler: typeof fake.route }) => {
      if (name === "settingsEmailAlertsTestEmail") fake.route = options.handler;
    },
    timer: vi.fn(),
  },
}));
vi.mock("nodemailer", () => ({ createTransport: fake.transport }));
vi.mock("../lib/settingsService", () => ({
  loadEmailAlertsSettings: async () => settings,
  getSmtpPassword: fake.password,
}));
vi.mock("../lib/securityManagementSqlWriteRepository", () => ({ setSqlPasswordResetToken: fake.token }));
vi.mock("../lib/emailOutboxSqlRepository", () => ({
  claimSqlEmailBatch: fake.claim, renewSqlEmailClaim: fake.renew, completeSqlEmailAttempt: fake.complete,
  suppressSqlEmailClaim: fake.suppress, enqueueSqlEmail: fake.enqueue,
}));
vi.mock("../lib/rateLimit", () => ({ consumeRateLimit: fake.cap }));
vi.mock("../lib/roleDefinitionStore", () => ({ loadRoleDefinitions: async () => [] }));
vi.mock("../lib/auth", () => ({
  requireUser: vi.fn(),
  loadUserProfile: async () => ({ id: "qa-admin", displayName: "Synthetic User" }),
}));
vi.mock("../lib/managementAccess", () => ({
  canSendTestEmail: fake.permission,
}));

import "../functions/settings";
import { processSqlEmailOutbox } from "../functions/processEmailOutbox";
import { qaEmailUtcDay } from "../lib/qaEmailPolicy";
import { sendEmail } from "../lib/emailService";

const recipient = "qa-mailbox@example.test";
const generalMessage: ClaimedEmail = {
  notificationKey: 1, sourceId: "synthetic", type: "password_notification", entityType: "user",
  entityId: "synthetic-user", taskId: null, attemptNo: 1, subject: "Actual workflow subject",
  metadata: { template: "password_reset", html: "never deliver", text: "never deliver" },
  recipients: [{ type: "to", email: "unapproved@example.test" }],
};
const testMessage = (): ClaimedEmail => ({
  ...generalMessage, type: "test_email", entityType: "settings", entityId: "email-alerts",
  metadata: { ...generalMessage.metadata, qaManualTestDate: qaEmailUtcDay() },
  recipients: [{ type: "to", email: recipient }],
});

describe("QA test email delivery", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("PORTAL_SAG_ENVIRONMENT", "qa");
    vi.stubEnv("QA_EMAIL_TEST_RECIPIENT", recipient);
    vi.stubEnv("QA_EMAIL_EXTERNAL_TEST_ENABLED", "false");
    fake.permission.mockReturnValue(true);
    fake.renew.mockResolvedValue(true);
    fake.cap.mockResolvedValue({ allowed: true });
    fake.password.mockResolvedValue("unit-test-only");
    fake.enqueue.mockResolvedValue({ created: true });
    fake.sendMail.mockResolvedValue({ messageId: "unit-test-id" });
    fake.transport.mockReturnValue({ sendMail: fake.sendMail });
    fake.claim.mockResolvedValue([]);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("never calls the transport or mutates a reset token for a normal QA job, even with opt-in", async () => {
    vi.stubEnv("QA_EMAIL_EXTERNAL_TEST_ENABLED", "true");
    fake.claim.mockResolvedValueOnce([generalMessage]);
    const log = vi.fn();
    expect(await processSqlEmailOutbox(log)).toEqual({ claimed: 1, sent: 0, failed: 1 });
    expect(fake.suppress).toHaveBeenCalledWith(generalMessage, expect.any(String), "qa");
    for (const fn of [fake.sendMail, fake.password, fake.token, fake.cap]) expect(fn).not.toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("never deliver");
    expect(await sendEmail({ to: "unapproved@example.test", subject: "ordinary" }, settings,
      { outboxClaimed: true, beforeSend: async () => true })).toMatchObject({ ok: false });
    expect(fake.sendMail).not.toHaveBeenCalled();
  });

  it("requires permission and opt-in; a POST only queues the fixed recipient and respects the shared quota", async () => {
    const requestJSON = vi.fn().mockResolvedValue({ to: "unapproved@example.test", html: "never deliver" });
    const request = { json: requestJSON } as unknown as HttpRequest;
    expect((await fake.route!(request)).status).toBe(403);
    vi.stubEnv("QA_EMAIL_EXTERNAL_TEST_ENABLED", "true");
    fake.permission.mockReturnValue(false);
    expect((await fake.route!(request)).status).toBe(403);
    expect(fake.enqueue).not.toHaveBeenCalled();
    fake.permission.mockReturnValue(true);
    expect((await fake.route!(request)).status).toBe(200);
    expect(requestJSON).not.toHaveBeenCalled();
    expect(fake.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      type: "test_email", recipients: [{ email: recipient }], subject: expect.stringMatching(/^\[QA\]/),
      metadata: { qaManualTestDate: qaEmailUtcDay() },
    }));
    fake.cap.mockResolvedValue({ allowed: false });
    expect((await fake.route!(request)).status).toBe(429);
    expect(fake.enqueue).toHaveBeenCalledTimes(1);
    expect(fake.sendMail).not.toHaveBeenCalled();
    fake.cap.mockRejectedValue(new Error("unit-test internal SQL detail"));
    expect(await fake.route!(request)).toEqual({
      status: 503, jsonBody: { error: "No se pudo registrar la prueba de correo en QA." },
    });
  });

  it("rebuilds the authorised synthetic envelope and makes no external retry", async () => {
    vi.stubEnv("QA_EMAIL_EXTERNAL_TEST_ENABLED", "true");
    const message = testMessage();
    fake.claim.mockResolvedValueOnce([message]).mockResolvedValueOnce([{ ...message, attemptNo: 2 }]);
    expect(await processSqlEmailOutbox(vi.fn())).toEqual({ claimed: 2, sent: 1, failed: 1 });
    expect(fake.sendMail).toHaveBeenCalledOnce();
    expect(fake.transport).toHaveBeenCalledWith(expect.objectContaining({ requireTLS: true }));
    expect(fake.sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: recipient, subject: expect.stringMatching(/^\[QA\]/), text: expect.stringContaining("sintético"),
    }));
    expect(JSON.stringify(fake.sendMail.mock.calls)).not.toContain("never deliver");
    expect(fake.complete).toHaveBeenCalledWith(message, expect.any(String), expect.objectContaining({ noRetry: true }));
  });

  it("does not hand off to the provider when the transport quota is exhausted or cannot be verified", async () => {
    vi.stubEnv("QA_EMAIL_EXTERNAL_TEST_ENABLED", "true");
    fake.cap.mockResolvedValueOnce({ allowed: false }).mockRejectedValueOnce(new Error("unit-test SQL failure"));
    fake.claim.mockResolvedValueOnce([testMessage()]).mockResolvedValueOnce([testMessage()]);
    expect(await processSqlEmailOutbox(vi.fn())).toEqual({ claimed: 2, sent: 0, failed: 2 });
    expect(fake.sendMail).not.toHaveBeenCalled();
    expect(fake.suppress).toHaveBeenCalledTimes(2);
  });
});
