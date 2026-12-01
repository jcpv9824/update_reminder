import { app, HttpRequest, HttpResponseInit } from "@azure/functions";
import { z } from "zod";
import { requireUser, loadUserProfile } from "../lib/auth";
import { writeAuditLog } from "../lib/audit";
import { loadEmailAlertsSettings, sanitizeForResponse, saveEmailAlertsSettings } from "../lib/settingsService";
import { buildTestEmail } from "../lib/emailService";
import { badRequest, forbidden, ok, serverError } from "../lib/http";
import { enforceRequestRateLimit, RATE_LIMIT_POLICIES } from "../lib/rateLimit";
import { loadRoleDefinitions } from "../lib/roleDefinitionStore";
import { canEditEmailAlerts, canSendTestEmail, canViewEmailAlerts } from "../lib/managementAccess";
import { enqueueSqlEmail } from "../lib/emailOutboxSqlRepository";
import { qaEmailIsolated, qaEmailUtcDay, qaTestEnvelope, reserveQaEmailQuota } from "../lib/qaEmailPolicy";
import { randomUUID } from "node:crypto";

async function getProfile(req: HttpRequest) {
  const auth = await requireUser(req);
  const profile = await loadUserProfile(auth);
  if (!profile) throw Object.assign(new Error("Usuario no registrado."), { status: 403 });
  return profile;
}

const EmailSchema = z.string().trim().email();
const OptionalTrimmedString = z.string().trim().optional();

const SettingsSchema = z.object({
  emailProvider: z.enum(["mock", "smtp", "sendgrid", "acs"]).optional(),
  emailFrom: EmailSchema.optional(),
  emailFromName: OptionalTrimmedString,
  frontendBaseUrl: OptionalTrimmedString,
  smtpHost: OptionalTrimmedString,
  smtpPort: z.number().int().min(1).max(65535).optional(),
  smtpSecure: z.boolean().optional(),
  smtpUser: EmailSchema.optional(),
  smtpPassword: OptionalTrimmedString,
  remindersEnabled: z.boolean().optional(),
  defaultReminderDaysBefore: z.array(z.number().int().min(0)).optional(),
  defaultReminderTime: z.string().optional(),
  defaultTimezone: z.string().optional(),
  overdueAlertsEnabled: z.boolean().optional(),
  overdueAlertTime: z.string().optional(),
  overdueAlertTimezone: z.string().optional(),
  overdueAlertRecipientsMode: z.enum(["admins", "adminsAndClientManagers", "customEmails"]).optional(),
  customAdminAlertEmails: z.array(EmailSchema).optional(),
  overdueAlertRecipientRoleIds: z.array(z.string()).optional(),
  overdueAlertCustomEmails: z.array(EmailSchema).optional(),
  overdueAlertFrequency: z.enum(["daily", "weekly"]).optional(),
  overdueAlertWeekdays: z.array(z.enum(["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"])).optional(),
  blockedAlertsEnabled: z.boolean().optional(),
  blockedAlertRecipientRoleIds: z.array(z.string()).optional(),
  blockedAlertCustomEmails: z.array(EmailSchema).optional(),
  blockedAlertSendImmediately: z.boolean().optional(),
  blockedAlertIncludeInOverdueSummary: z.boolean().optional(),
  blockedReminderEnabled: z.boolean().optional(),
  blockedReminderDaysAfter: z.array(z.number().int().min(1)).optional(),
  blockedReminderTime: z.string().optional(),
  blockedReminderTimezone: z.string().optional(),
  administrativeReminders: z.object({
    sagWebVersionReminder: z.object({
      enabled: z.boolean(),
      recipients: z.array(EmailSchema),
      sendRule: z.enum(["first_day", "last_day", "last_business_day", "fixed_day"]).optional(),
      dayOfMonth: z.number().int().min(1).max(28),
      time: z.string(),
      timezone: z.string(),
      subject: z.string().min(1),
    }),
    whatsNewReminder: z.object({
      enabled: z.boolean(),
      recipients: z.array(EmailSchema),
      sendRule: z.enum(["first_day", "last_day", "last_business_day", "fixed_day"]).optional(),
      dayOfMonth: z.number().int().min(1).max(28),
      time: z.string(),
      timezone: z.string(),
      subject: z.string().min(1),
    }),
  }).optional(),
  passwordNotificationEnabled: z.boolean().optional(),
  sendTemporaryPasswordByEmail: z.boolean().optional(),
});

app.http("settingsEmailAlertsGet", {
  route: "settings/email-alerts",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: async (req): Promise<HttpResponseInit> => {
    try {
      const user = await getProfile(req);
      const roles = await loadRoleDefinitions();
      if (!canViewEmailAlerts(user, roles)) return forbidden();
      const s = await loadEmailAlertsSettings();
      const sanitized = sanitizeForResponse(s);
      return ok(qaEmailIsolated()
        ? { ...sanitized, qaEmailTest: { enabled: canSendTestEmail(user, roles) && !!qaTestEnvelope() } }
        : sanitized);
    } catch (e) { return serverError(e); }
  },
});

app.http("settingsEmailAlertsUpdate", {
  route: "settings/email-alerts",
  methods: ["PUT"],
  authLevel: "anonymous",
  handler: async (req): Promise<HttpResponseInit> => {
    try {
      const admin = await getProfile(req);
      if (!canEditEmailAlerts(admin, await loadRoleDefinitions())) return forbidden();
      const body = await req.json();
      const parsed = SettingsSchema.safeParse(body);
      if (!parsed.success) return badRequest(parsed.error.issues[0].message);
      const passwordChanged = typeof parsed.data.smtpPassword === "string" && parsed.data.smtpPassword.length > 0;
      const next = await saveEmailAlertsSettings({ patch: parsed.data, performedBy: admin.id });
      // Auditar sin incluir la contraseña SMTP. El sanitizador de audit ya
      // omite "password"; aquí enviamos solo claves seguras.
      await writeAuditLog({
        entityType: "settings",
        entityId: "email-alerts",
        action: passwordChanged ? "smtp_password_updated" : "email_alert_settings_updated",
        performedBy: admin.id,
        performedByEmail: admin.email,
        after: sanitizeForResponse(next),
      });
      return ok(sanitizeForResponse(next));
    } catch (e) { return serverError(e); }
  },
});

const TestSchema = z.object({ to: z.string().trim().email("Correo destinatario no válido.") });

app.http("settingsEmailAlertsTestEmail", {
  route: "settings/email-alerts/test-email",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: async (req): Promise<HttpResponseInit> => {
    try {
      const admin = await getProfile(req);
      if (!canSendTestEmail(admin, await loadRoleDefinitions())) return forbidden();
      if (qaEmailIsolated()) {
        const envelope = qaTestEnvelope();
        if (!envelope) return forbidden("El envío externo de prueba no está habilitado en QA.");
        try {
          const now = new Date();
          if (!await reserveQaEmailQuota("queue", now)) {
            return { status: 429, jsonBody: { error: "Se alcanzó el límite diario de pruebas de correo en QA (UTC)." } };
          }
          const queued = await enqueueSqlEmail({
            type: "test_email",
            idempotencyKey: `qa-test-email:${admin.id}:${randomUUID()}`,
            entityType: "settings", entityId: "email-alerts", subject: envelope.subject,
            text: envelope.text, html: envelope.html, recipients: [{ email: envelope.to }],
            metadata: { qaManualTestDate: qaEmailUtcDay(now) }, createdBy: admin.id,
          });
          return ok({ ok: queued.created, message: queued.created ? "Correo de prueba QA puesto en cola." : "La prueba de correo QA ya estaba en cola." });
        } catch {
          return { status: 503, jsonBody: { error: "No se pudo registrar la prueba de correo en QA." } };
        }
      }
      const body = await req.json();
      const parsed = TestSchema.safeParse(body);
      if (!parsed.success) return badRequest(parsed.error.issues[0].message);
      const limited = await enforceRequestRateLimit(req, "email_test", `${admin.id}:${parsed.data.to}`, RATE_LIMIT_POLICIES.testEmail);
      if (limited) return limited;
      const settings = await loadEmailAlertsSettings();
      const email = buildTestEmail({
        recipientName: admin.displayName,
        frontendBaseUrl: settings.frontendBaseUrl || process.env.FRONTEND_BASE_URL,
        provider: settings.emailProvider || process.env.EMAIL_PROVIDER,
        emailFrom: settings.emailFrom,
        sentAt: new Date(),
        timezone: process.env.APP_TIMEZONE || "America/Bogota",
      });
      const queued = await enqueueSqlEmail({
        type: "test_email",
        idempotencyKey: `test-email:${admin.id}:${randomUUID()}`,
        entityType: "settings", entityId: "email-alerts", subject: email.subject,
        text: email.text, html: email.html, recipients: [{ email: parsed.data.to, name: admin.displayName }],
        metadata: { test: true, provider: settings.emailProvider }, createdBy: admin.id,
      });
      return ok({ ok: queued.created, message: queued.created ? "Correo de prueba puesto en cola correctamente." : "El correo de prueba ya estaba en cola." });
    } catch (e) { return serverError(e); }
  },
});
