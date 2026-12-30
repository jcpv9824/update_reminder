// Ejecutar desde el paquete de QA extraído con QA_PROFILE_FILE del entorno TEST.
// Ejecuta el servicio de guardado directo y la construcción del plan del paquete.
// Sustituye el validador de destinos, la persistencia y las tareas por recursos
// ficticios. Una tabla temporal de conexión queda dentro de un ROLLBACK externo.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const qa = require("node:module").createRequire(require("node:path").resolve("package.json"));
const sql = qa("mssql");
const { saveCatalogScheduleDirect } = qa("./dist/src/lib/catalogScheduleDirectSave");
const { normalizeCatalogDraftDefinition } = qa("./dist/src/lib/catalogScheduleDraftProposal");
const { randomUUID } = require("node:crypto");

async function run() {
  const values = fs.readFileSync(process.env.QA_PROFILE_FILE, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
  const p = Object.fromEntries(values.filter(s => /^(SQL_[A-Z_]+|PORTAL_SAG_ENVIRONMENT)=/.test(s))
    .map(s => [s.slice(0, s.indexOf("=")), s.slice(s.indexOf("=") + 1)]));
  assert.equal(p.PORTAL_SAG_ENVIRONMENT, "qa");
  assert.equal(p.SQL_DATABASE, "PortalSAGWeb-TEST");
  const [server, port] = p.SQL_SERVER_HOST.split(",");
  const pool = await sql.connect({ server, port: Number(port), user: p.SQL_USERNAME, password: p.SQL_PASSWORD,
    database: p.SQL_DATABASE, options: { encrypt: true, trustServerCertificate: false } });
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    await tx.request().batch(`
      IF DB_NAME()<>N'PortalSAGWeb-TEST' OR @@TRANCOUNT<>1 THROW 51000,'QA only',1;
      CREATE TABLE #qa_plan (proposal uniqueidentifier PRIMARY KEY, actor nvarchar(150), digest binary(32), body nvarchar(max));
    `);
    for (const [mode, target] of [["manual","domain"],["manual","database"],["manual","both"],["licensing","both"]]) {
      const id = randomUUID();
      const kinds = target === "both" ? ["domain", "database"] : [target];
      const pins = kinds.map(kind => ({ kind, physicalId: randomUUID(), linkId: randomUUID(), include: true }));
      const links = pins.map(pin => ({ ...pin, targetSourceId: pin.kind === "domain" ? "qa-domain" : "qa-db",
        customerId: "qa-customer", customerName: "Prueba", domainId: "qa-domain", domainName: "qa.invalid" }));
      const input = { actorId: "qa-fixture", actorEmail: "fixture@example.invalid", portalEnvironment: "qa",
        matchKeyVersion: 1, allowedKinds: kinds, allowLicensing: mode === "licensing",
        checkedAt: new Date("2030-06-22T12:00:00Z"), name: "Ejercicio aislado",
        previewId: "v1." + id + ".fixture", linkIds: kinds.map((_, i) => (i ? "b" : "a").repeat(64)),
        scope: { mode, target, environment: "test", date: "2030-06-23",
          ...(mode === "manual" ? { customerId: randomUUID() } : { moduleCode: "A" }) },
        calendar: { frequencyType: "weekly", everyNWeeks: 1, weekdays: ["MONDAY"] },
        assignment: { mode: "role", ...(target !== "domain" && { databaseRole: "database_updater" }),
          ...(target !== "database" && { domainRole: "domain_updater" }) } };
      let valid = false;
      const stored = { id, name: input.name, actorId: input.actorId, environment: "qa", scope: input.scope, pins,
        moduleId: mode === "licensing" ? "fixture-module" : null,
        calendar: input.calendar, definition: normalizeCatalogDraftDefinition(input) };
      const io = {
        transaction: fn => fn(tx),
        replay: async (db, request, key, digest) => {
          const res = await db.request().input("id", sql.UniqueIdentifier, key)
            .query("SELECT actor,digest,body FROM #qa_plan WHERE proposal=@id");
          const row = res.recordset[0];
          if (!row) return null;
          if (!row.digest.equals(digest) || row.actor !== request.actorId) throw Object.assign(Error(), { status:409 });
          return { id: JSON.parse(row.body).id, status:"created", replayed:true };
        },
        stage: (_request, consume) => consume(tx, { intentId:id, pins, links: valid ? links : [],
          validUntil: new Date("2030-06-22T12:05:00Z"), tightenDeadline: () => {} }),
        read: async () => stored,
        materialize: async (db, plan, meta) => {
          assert.equal(plan.record.selectionMode, mode);
          assert.equal(plan.record.clientId, "qa-customer");
          assert.equal(plan.record.domainId, "qa-domain");
          if (mode === "licensing") assert.deepEqual(plan.record.licensingScope.licenseModuleIds, ["fixture-module"]);
          else {
            assert.deepEqual(plan.exactManualPins, pins.map(pin => ({
              linkId: pin.linkId, kind: pin.kind, targetId: pin.physicalId,
            })));
            assert.equal(plan.record.manualEnvironment, "test");
          }
          const result = await db.request().input("id",sql.UniqueIdentifier,id)
            .input("digest",sql.Binary(32),meta.requestSha).input("actor",sql.NVarChar(150),meta.actor.id)
            .input("body",sql.NVarChar(sql.MAX),JSON.stringify(plan.record))
            .query("INSERT #qa_plan VALUES(@id,@actor,@digest,@body)");
          assert.equal(result.rowsAffected[0],1);
          return { id:plan.record.id, status:"created" };
        },
        freeze: () => assert.fail("No activar tareas"), locationKey: () => assert.fail("No usar destinos externos"),
      };
      await assert.rejects(saveCatalogScheduleDirect(input,io), {status:409});
      valid = true;
      const saved = await saveCatalogScheduleDirect(input,io);
      assert.deepEqual(saved,{id:"catalog-draft-"+id,status:"created"});
      assert.deepEqual(await saveCatalogScheduleDirect(input,io),{...saved,replayed:true});
      await assert.rejects(saveCatalogScheduleDirect({...input,actorId:"otro"},io), {status:409});
      await assert.rejects(saveCatalogScheduleDirect({...input,name:"Otro alcance"},io), {status:409});
      console.log(mode,target,"sin destino rechazado, guardado, reintento y conflicto OK");
    }
    assert.equal((await tx.request().query("SELECT COUNT(*) n FROM #qa_plan")).recordset[0].n,4);
  } finally {
    await tx.rollback();
    console.log("ROLLBACK completado en TEST");
  }
}
run().catch(e=>{console.error("Prueba fallida",e.name,e.code,e.number,e.status,e.stack?.split("\n").find(l=>l.includes("guardado-aislado.cjs:")));process.exitCode=1}).finally(()=>sql.close());
