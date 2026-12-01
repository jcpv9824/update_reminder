import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { qaEmailIsolated, qaTestEnvelope, qaTestClaimMatches, reserveQaEmailQuota } from "../lib/qaEmailPolicy";

const recipient = "qa-mailbox@example.test";
const sender = vi.hoisted(() => ({ consume: vi.fn() }));
vi.mock("../lib/rateLimit", () => ({ consumeRateLimit: sender.consume }));

describe("QA email policy", () => {
  beforeEach(() => {
    vi.stubEnv("PORTAL_SAG_ENVIRONMENT", "qa");
    vi.stubEnv("QA_EMAIL_EXTERNAL_TEST_ENABLED", "true");
    vi.stubEnv("QA_EMAIL_TEST_RECIPIENT", recipient);
    sender.consume.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("requires QA, explicit opt-in and exactly one valid configured recipient", () => {
    expect(qaEmailIsolated()).toBe(true);
    expect(qaTestEnvelope()).toMatchObject({ to: recipient, subject: expect.stringMatching(/^\[QA\]/) });
    vi.stubEnv("QA_EMAIL_TEST_RECIPIENT", "qa-mailbox@example.test,external@example.test");
    expect(qaTestEnvelope()).toBeNull();
    vi.stubEnv("QA_EMAIL_TEST_RECIPIENT", recipient);
    vi.stubEnv("QA_EMAIL_EXTERNAL_TEST_ENABLED", undefined);
    expect(qaTestEnvelope()).toBeNull();
    vi.stubEnv("QA_EMAIL_EXTERNAL_TEST_ENABLED", "true");
    vi.stubEnv("PORTAL_SAG_ENVIRONMENT", "production");
    expect(qaEmailIsolated()).toBe(false);
    expect(qaTestEnvelope()).toBeNull();
  });

  it("rejects retries, normal notifications, changed recipients, cc/bcc and stale queued tests", () => {
    const day = "2026-12-01";
    const claim = {
      type: "test_email", entityType: "settings", entityId: "email-alerts", attemptNo: 1,
      metadata: { qaManualTestDate: day }, recipients: [{ type: "to", email: recipient }],
    } as const;
    expect(qaTestClaimMatches(claim, day)).toBe(true);
    expect(qaTestClaimMatches({ ...claim, attemptNo: 2 }, day)).toBe(false);
    expect(qaTestClaimMatches({ ...claim, type: "password_notification" }, day)).toBe(false);
    expect(qaTestClaimMatches(claim, "2026-12-02")).toBe(false);
    expect(qaTestClaimMatches({ ...claim, recipients: [{ type: "to", email: "external@example.test" }] }, day)).toBe(false);
    expect(qaTestClaimMatches({ ...claim, recipients: [...claim.recipients, { type: "bcc", email: recipient }] }, day)).toBe(false);
    vi.stubEnv("QA_EMAIL_EXTERNAL_TEST_ENABLED", "false");
    expect(qaTestClaimMatches(claim, day)).toBe(false);
  });

  it("reserves the shared UTC-day quota with distinct queue and actual transport counters", async () => {
    sender.consume.mockResolvedValue({ allowed: true });
    await expect(reserveQaEmailQuota("queue", new Date("2026-12-01T23:59:59Z"))).resolves.toBe(true);
    sender.consume.mockResolvedValue({ allowed: false });
    await expect(reserveQaEmailQuota("deliver", new Date("2026-12-01T23:59:59Z"))).resolves.toBe(false);
    expect(sender.consume.mock.calls.map(([args]) => [args.scope, args.key, args.policy.maxAttempts])).toEqual([
      ["qa_email_queue", "2026-12-01", 3], ["qa_email_deliver", "2026-12-01", 3],
    ]);
  });
});
