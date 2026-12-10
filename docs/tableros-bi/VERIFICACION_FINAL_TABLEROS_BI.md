# Verificación final — Tableros BI (T7)

Rama `feature/tableros-bi`, HEAD `17757fb`, worktree `erp-tableros-bi`. Fecha: 2026-12-10.
Agente: qa-release. Nada se editó, salvo este informe. No se conectó a ninguna base ni servicio
(solo el registro de npm para la auditoría).

## Resultado

**Verificado en local y listo para QA (QA-ready). No está desplegado.** Builds y suites completas
de API y frontend en verde, pruebas del logo sin cambios y en verde, auditoría de dependencias
aprobada y contrato API↔pantalla consistente. Ningún hallazgo bloquea la liberación.

Quedan **brechas de cobertura** (ninguna bloqueante): la sesión SQL real
(`api/src/lib/biDashboardDatabase.ts`) y el store SQL de tipos
(`api/src/lib/biDashboardTypesSqlRepository.ts`) no tienen pruebas unitarias. Su comportamiento
solo lo respaldan la inspección del código y la prueba real T6. Además, la prueba que busca la
contraseña no revisa los logs. Detalle en «Brechas».

Estado: verificado en local / QA-ready. **No** está production-ready hasta T9 (migración 088 y
publicación del API), que requiere autorización explícita.

## Comandos y conteos exactos

Corridos uno a la vez, sin suites en paralelo.

| # | Comando | Resultado |
|---|---|---|
| 1 | `cd api && npm run build` | exit 0, sin errores de TypeScript |
| 1 | `cd api && npx vitest run` | **251 archivos pasaron (251); 3097 pruebas pasaron, 4 omitidas (3101)**; exit 0; 211,9 s |
| 2 | `cd frontend && npm run build` | exit 0 (`TablerosBiPage` 24,70 kB, `TiposTableroBiPage` 8,04 kB) |
| 2 | `cd frontend && npx vitest run` | **61 archivos pasaron (61); 649 pruebas pasaron (649)**; exit 0; 193,7 s |
| 3 | `git diff --stat origin/main -- api/src/tests/companyStorageSetup.test.ts api/src/tests/sqlTlsGuard.test.ts api/src/tests/companyLogo.test.ts frontend/src/tests/LogoCompaniaPage.test.tsx` | **salida vacía** (`origin/main` = `b3293e2`, ancestro de HEAD) |
| 3 | `cd api && npx vitest run` con los 3 archivos del logo | 3 archivos, **91 pruebas pasaron** |
| 3 | `cd frontend && npx vitest run src/tests/LogoCompaniaPage.test.tsx` | 1 archivo, **7 pruebas pasaron** |
| 4 | `cd api && npm run security:audit` | exit 0: «Dependency audit passed with reviewed advisory exceptions (minimatch).» |
| 4 | `cd api && npm run security:audit:prod` | exit 0: sin hallazgos moderados o mayores |
| 4 | `cd frontend && npm run security:audit` | exit 0: sin hallazgos moderados o mayores |
| 4 | `cd frontend && npm run security:audit:prod` | exit 0: sin hallazgos moderados o mayores |
| — | Solo las pruebas BI de la API (`src/tests/biDashboard*`) | 7 archivos, **370 pruebas pasaron** |
| — | Solo las pruebas BI del frontend (`TablerosBi*`, `TiposTableroBi*`, `tablerosBi*`) | 4 archivos, **130 pruebas pasaron** |

Notas:
- Las 4 pruebas omitidas de la API no son de Tableros BI (las 370 pruebas BI pasan y ninguna se omite).
- Auditoría: hoy la excepción temporal de picomatch (GHSA-fc5q-39xc-vjpf, vence el 2026-12-15) **no
  se usó**. El script no imprimió «TEMPORARY exception in use» y la única excepción aplicada fue la
  de minimatch, que ya estaba en la lista permanente revisada. Esa fecha vence en 5 días. Si el
  aviso de picomatch reaparece después del 15-dic, el CI fallará.
- `git status --short` solo muestra `M frontend/tsconfig.tsbuildinfo`, un artefacto de build que
  no se debe incluir en el commit.

## Matriz — ESPEC §14 (CA-01…CA-30)

Rutas: API = `api/src/tests/`, Front = `frontend/src/tests/`. Todas las pruebas citadas pasan.

| CA | Prueba(s) | Estado |
|---|---|---|
| CA-01 | API `biDashboardsHttp.test.ts` «CA-01 sin permiso view: %s → 403 sin tocar nada» (5 endpoints) + «sin sesión → 401». Front `TablerosBiPage.test.tsx` «CA-01 sin implementation.bi_dashboards.view la ruta muestra No autorizado…»; `tablerosBiMenu.test.ts` «CA-01 sin … no aparece «Tableros BI»» | Cubierto |
| CA-02 | API `biDashboardsHttp` «CA-02 sin permiso apply: apply → 403 sin auditar ni abrir la base», «…%s sigue respondiendo 200». Front `TablerosBiPage` «CA-02 sin … apply «Aplicar en la base» está deshabilitado con el texto de §11» | Cubierto |
| CA-03 | API `biDashboardSetup.test.ts` «CA-03 nunca llama apply y siempre cierra la sesión», «CA-03 cierra la sesión aunque inspect falle…», «CA-03/CA-16 pide hasta 5.000 usuarios… no escribe y cierra», «CA-03 cierra la sesión aunque listUsers falle» | Cubierto (con sesión falsa) |
| CA-04 | API `biDashboardSetup` «CA-04 si parametros_web falla…», «CA-04 JSON ilegible…», «CA-04 faltan varias tablas o columnas…», «CA-04 sin permiso para ninguna de las dos escrituras…», «CA-04 faltan INF e INF2…» y `it.each` de errores de §3.2 | Cubierto |
| CA-05 | API `biDashboardSetup` «CA-05 base correcta con un código de tipo faltante…», «CA-05 ningún código de tipo existe…». Front `TablerosBiPage` «CA-05 select «Tipo de tablero»… el no disponible deshabilitado» | Cubierto |
| CA-06 | API `biDashboardLink.test.ts` «CA-06 normalizeDashboardUrl: tabla de casos compartida…» (≥12 casos + `it.each` sobre los 60 casos). Front `tablerosBiDashboardLink.test.ts` «normalizeDashboardUrl · tabla compartida con el API (CA-06)» + casos propios §5, §16.2 | Cubierto (60 casos compartidos) |
| CA-07 | API `biDashboardJson.test.ts` «CA-07 mergeDashboards» (8 pruebas: reemplazo en su lugar, max+1, orden por typeOrder, desconocidos al final, json exacto, extra intacto) | Cubierto |
| CA-08 | API `biDashboardJson` «CA-08 parseDashboardsJson» (null/vacío, inválido, no arreglo, sin tipo, id y tipo repetidos) | Cubierto |
| CA-09 | API `biDashboardSetup` «CA-09 envía a la sesión el plan exacto…», «CA-09 sin usuarios…», «CA-09 un solo tipo: menuCodes = INF, INF2…», «CA-09 escribe el enlace ya normalizado» | Cubierto (en el borde de la sesión) |
| CA-10 | API `biDashboardSetup` «CA-10 huella distinta → 409 stale…»; `biDashboardsHttp` «fallo stale → … applyStale» | Cubierto |
| CA-11 | API `biDashboardSetup` «CA-11 error de la sesión durante apply → databaseChanged:false… tipos no marcados», «CA-11 un BiDashboardError de la sesión conserva su estado…» | Cubierto (en el borde de la sesión) |
| CA-12 | API `biDashboardSetup` «CA-12 COMMIT incierto y la relectura… igual → éxito / distinta / no se puede volver a abrir / falla → 502», «B3 (§16.4) … newJson igual al JSON leído → 502» | Cubierto |
| CA-13 | API `biDashboardsHttp` «si la auditoría previa falla → 503… openDatabase NO se llama», «ninguna llamada de auditoría ni respuesta contiene contraseña, servidor, usuario SQL ni URL» | Cubierto |
| CA-14 | API `biDashboardSetup` «CA-14 usuarios que ya no son válidos → 409…», «CA-14 tipo inexistente / inactivo / código de menú que no existe → 409 unavailableTypeIds» | Cubierto |
| CA-15 | API `biDashboardsHttp` «CA-15 validación del cuerpo» (llaves de más, typeId repetido, URL inválida, `</script>`, >2000, no JSON, >64 KB); `biDashboardSetup` «CA-15 typeId repetido → 400» | Cubierto |
| CA-16 | API `biDashboardJson` «CA-16 formatNit»; `biDashboardsHttp` «users 200 = ejemplo users (CA-16)» | Cubierto |
| CA-17 | API `biDashboardLink` «CA-17 createPowerBiLinkVerifier (fetchJson falso, sin red)»: 200, 401/403/404, 500/502/429/301, error de red, timeout, llave ilegible, formato malo sin red | Cubierto |
| CA-18 | API `biDashboardTypes.test.ts` «CA-18 autorización / listar / crear / editar / reordenar» (validación, duplicado, `used`, `rowVersion`, reorder incompleto → 400, 403, auditoría) | **Parcial**: duplicados, `rowVersion` y «tipo usado» se prueban con un store falso que imita las reglas; el store SQL que las hace cumplir según §15.1 (`biDashboardTypesSqlRepository.ts`) no tiene prueba |
| CA-19 | Paso 3 de este informe: diff vacío; 91 + 7 pruebas en verde | Cubierto |
| CA-20 | Front `TablerosBiPage` «CA-20 no avanza sin probar la conexión», «CA-20 si blocking…», «CA-20 cambiar cualquier campo… invalida la prueba» | Cubierto |
| CA-21 | Front `TablerosBiPage` «CA-21 validación local…», «CA-21 «Vista previa» abre iframe…», «CA-21 agregar…», «CA-21 tipo repetido…», «CA-21 «Quitar»…», «CA-21 «Continuar» sin tableros…» | Cubierto |
| CA-22 | Front `TablerosBiPage` «búsqueda sin tildes ni mayúsculas (nombre), sin puntos (NIT) y por correo», ««Seleccionar todos» marca solo los visibles y el contador lo refleja» | Cubierto |
| CA-23 | Front `TablerosBiPage` ««Aplicar en la base» abre el diálogo; «Cancelar» lo cierra y no llama a apply», ««Sí, escribir en la base» envía a apply el cuerpo exacto del contrato…» | Cubierto |
| CA-24 | Front `TablerosBiPage` ««Terminar» vuelve al paso 1 con los campos de conexión llenos», ««Configurar otro tablero…» repite database/check y vuelve al paso 2…» | Cubierto |
| CA-25 | Front `TablerosBiPage` «409 stale…», «409 invalidUserIds…», «502 databaseChanged unknown…» | Cubierto |
| CA-26 | Front `TablerosBiPage` «la contraseña viaja en cada solicitud pero nunca se guarda en localStorage/sessionStorage ni va en la URL» | Cubierto |
| CA-27 | Front `TiposTableroBiPage.test.tsx` «Tipos de tablero BI · pantalla (CA-27, CA-28)» (lista, crear, editar, `used` deshabilita, Subir/Bajar → PUT order, casilla Activo → PATCH) | Cubierto |
| CA-28 | API `biDashboardContract.test.ts` «CA-28 el espejo coincide…», «CA-28 contract-examples.json cumple los tipos…», «CA-28 coherencia interna…»; `biDashboardsHttp` «CA-28 respuestas con la forma de contract-examples.json». Front `TablerosBiPage` y `TiposTableroBiPage` importan `contract-examples.json`. Cruce manual abajo | Cubierto |
| CA-29 | API `biDashboardMigration.test.ts` «CA-29 migración 088…» (MANIFEST, guardas, applock, re-ejecutable, «siembra los 4 tipos de la ESPEC §16.1», «Shapethy no está en la semilla», GRANT/DENY, permisos a super_admin) | Cubierto (prueba estática del texto) |
| CA-30 | Pasos 1 y 2: `npm run build` exit 0 en api y frontend | Cubierto |

## Matriz — PLAN §6 (CA-01…CA-18)

| CA plan | Prueba(s) / evidencia | Estado |
|---|---|---|
| CA-01 | Igual que ESPEC CA-01 | Cubierto |
| CA-02 | Igual que ESPEC CA-02 | Cubierto |
| CA-03 | ESPEC CA-03 (sesión espía: `apply` nunca llamado) | Cubierto en el borde de la sesión. Que `inspect`/`listUsers` en SQL real solo hagan SELECT se ve por inspección y en T6 (huella igual) |
| CA-04 | ESPEC CA-04 | Cubierto |
| CA-05 | ESPEC CA-05 | Cubierto |
| CA-06 | ESPEC CA-06; `url-cases.json` incluye los casos de `revisar_url_tablero` (edición, edición con sección, `/view?` sin r, r vacío, comilla simple, otro dominio, http, vacío…) | Cubierto. Ningún caso del JSON se rotula «los 8 casos de revisar_url_tablero»: se cubren por contenido, sin trazabilidad uno a uno |
| CA-07 | ESPEC CA-07 | Cubierto |
| CA-08 | «Solo activos con `ss_login_web` no vacío; NIT y nombre del tercero»: la forma y `formatNit` se prueban (ESPEC CA-16), pero el filtro vive en el SQL de `biDashboardDatabase.ts` (`WHERE u.sc_activo = 'S' AND NULLIF(LTRIM(RTRIM(u.ss_login_web)), '') IS NOT NULL`), que no tiene prueba. T6: 8 usuarios activos con correo, todos con NIT y correo en la muestra | **Cubierto en base real (T6)**; sin prueba unitaria del SQL |
| CA-09 | `INF`, `INF2` y código: cubierto (ESPEC CA-09). «Al perfil si lo hay» (`COALESCE(NULLIF(u.ka_nl_usuario_perfil,0), u.ka_nl_tercero)`) y «sin duplicados en dos aplicaciones seguidas» (`NOT EXISTS … WITH (UPDLOCK, HOLDLOCK)`) solo se ven por inspección. T6-bis: la inserción repetida en la misma transacción insertó **0** (la primera 4, destinos 2) | **Cubierto en base real (T6-bis)** |
| CA-10 | ESPEC CA-10 | Cubierto |
| CA-11 | «Rollback total» si fallan los permisos después de escribir el JSON: las pruebas solo verifican `databaseChanged:false` con una sesión falsa. El `transaction.rollback()` real de `biDashboardDatabase.ts` (línea ~289, con `SET XACT_ABORT ON`) no tiene prueba T6-bis: falla forzada en el INSERT de permisos después del UPDATE → 502 `databaseChanged:false`, `stage:"database"`, huella de `PowerBiTableros` igual | **Cubierto en base real (T6-bis)** |
| CA-12 | ESPEC CA-12 (incluye B3) | Cubierto |
| CA-13 | ESPEC CA-13 | Cubierto |
| CA-14 | ESPEC CA-24 | Cubierto |
| CA-15 | ESPEC CA-23 | Cubierto |
| CA-16 | Semilla **de 4** (§16.1, prevalece sobre «3» del plan): `biDashboardMigration` «siembra los 4 tipos…». Duplicado rechazado: `biDashboardTypes` «duplicado contra otro tipo → 409» y los `it.each` de crear. «Tipo en la lista» bloqueado si ya se usó: API «cambiar el tipo en la lista de un tipo usado → 409» + Front «tipo usado: «Tipo en la lista» deshabilitado». Desactivar lo saca del selector: `biDashboardsHttp` «wizardTypes 200: solo activos…» y `biDashboardSetup` «los tipos inactivos no aparecen» | Cubierto (duplicado/usado con store falso; ver ESPEC CA-18) |
| CA-17 | ESPEC CA-19 | Cubierto |
| CA-18 | `biDashboardsHttp` «ninguna llamada de auditoría ni respuesta contiene contraseña…» (7 escenarios de `apply`, incluido un error ELOGIN con la contraseña en el texto); «error inesperado → 500 sin detalles internos»; `biDashboardSetup` (errores de conexión, inspect y apply no contienen la contraseña); Front CA-26 | **Parcial**: ninguna prueba captura `context.log`/`console` para buscar la contraseña. La barrida HTTP completa solo cubre `apply`; `database/check` y `users` se cubren a nivel de servicio. Por inspección, el código BI no tiene llamadas de log (`grep` sin coincidencias en `functions/biDashboard*.ts` y `lib/biDashboard*.ts`) y `audit.ts` usa una lista blanca de campos por acción |

## Cruce del contrato (CA-28)

`frontend/src/pages/tablerosBi/types.ts` frente a `api/src/lib/biDashboardContract.ts`:

- **Rutas**: las 8 coinciden. El frontend las escribe con `/` inicial y el cliente agrega `/api`
  (`API_BASE_URL ?? "/api"`); el API las registra sin `/api`. `typeById` (función en el frontend)
  equivale a `{id}`, que el API registra como `{id:int}`. Los métodos coinciden: POST check, users,
  link/check y apply; GET wizardTypes; GET y POST types; PATCH typeById; PUT order. El frontend no
  llama a `wizardTypes`; usa los `types` de `database/check`, lo cual es válido.
- **Solicitudes**: `{database}` coincide con `DatabaseOnlySchema`; `{url}` con `LinkCheckSchema`;
  `ApplyRequest` con `ApplySchema` (database, dashboards[{typeId,url}], userIds,
  confirmationToken); `TypeCreateInput`/`TypeUpdateInput` con `TypeCreateSchema`/`TypeUpdateSchema`;
  `{ids}` con `TypesOrderSchema`. `BiDatabase` = `CompanyDatabaseSchema`
  (server, databaseName, username, password).
- **Respuestas**: `DatabaseCheckResponse`, `WizardType`, `DatabaseCheck`, `ExistingDashboard`,
  `UsersResponse`/`BiUser`, `LinkCheckResponse`, `ApplyResponse`, `BiErrorBody` (mismas etapas y
  campos), `BiDashboardType`, `TypesResponse`: **idénticos campo a campo**.
- **Diferencias (no son errores)**: el frontend no copia `BI_LIMITS.maxUserIdsPerApply` (5000) ni
  `maxDashboardsPerApply` (20). La pantalla permite un tablero por tipo y carga como máximo 5000
  usuarios, así que no se pueden superar en uso normal; el API valida de todos modos. Tampoco copia
  `BI_FRONTEND_PATHS` ni `CHECK_KEYS`, que la pantalla no necesita. `types.ts` es una copia manual:
  si el contrato cambia, nada lo sincroniza en tiempo de compilación. Mitigación: las dos suites
  validan contra el mismo `contract-examples.json`.
- **Incompatibilidades: ninguna.**

## `url-cases.json` compartido

- API: `api/src/tests/biDashboardLink.test.ts` lo lee con `readFileSync(new URL("../../../docs/tableros-bi/url-cases.json"))`
  y prueba `normalizeDashboardUrl` de `api/src/lib/biDashboardLink.ts` con todos los casos.
- Frontend: `frontend/src/tests/tablerosBiDashboardLink.test.ts` hace `import urlCases from "../../../docs/tableros-bi/url-cases.json"`
  y prueba `normalizeDashboardUrl` de `frontend/src/pages/tablerosBi/dashboardLink.ts`.
- 60 casos (≥ 12). Las dos implementaciones tienen la misma regla
  `DISALLOWED_ESCAPE = /%(22|27|3c|3e|5c|60)/i`. Confirmado.

## Evidencia de T6 aportada por el orquestador (no la reprodujo QA)

> Prueba real en `PruebasAsesoresPYA` con ROLLBACK forzado: 10 chequeos en ok; 8 usuarios activos
> con correo; Contable y Comercial reemplazados; Shapethy movido al final; se habrían insertado 4
> permisos para 2 destinos; la huella quedó igual después; 2 COMMIT interceptados como ROLLBACK.
> Las entradas Citas/Shapethy/Inventario que ya existen en esa base tienen la URL vacía y quedan
> sin tocar.

QA no se conectó a ninguna base. Esta evidencia se incluye tal como la entregó el orquestador.

## Brechas

1. **Sin pruebas unitarias de la sesión SQL real**: `api/src/lib/biDashboardDatabase.ts`
   (303 líneas: inspección, lista de usuarios, transacción de aplicar, perfil, permisos sin
   duplicar, rollback). Afecta los CA-08, 09 y 11 del plan. Solo hay inspección y T6, y T6 no probó
   una falla a mitad de la transacción ni una segunda aplicación.
2. **Sin pruebas del store SQL de tipos**: `api/src/lib/biDashboardTypesSqlRepository.ts`
   (unicidad 2627/2601, `rowVersion`, «tipo usado», `markUsed`). Afecta ESPEC CA-18 y plan CA-16.
3. **Plan CA-18**: la prueba de la contraseña no captura logs, y su barrida HTTP completa solo cubre
   `apply` (`api/src/tests/biDashboardsHttp.test.ts:300`).
4. Menor: `%3E` no tiene un caso aislado en `url-cases.json`; solo aparece junto a `%22`, que ya
   lo rechaza. El código sí lo incluye en la regla.
5. Menor: el plan pide «los 8 casos de `revisar_url_tablero`», pero la tabla no los rotula así; se
   cubren por contenido.
6. No se hizo el recorrido en navegador con API simulada que el plan pone en T7: el brief de esta
   tarea prohíbe iniciar servidores de desarrollo. Lo compensan las pruebas de pantalla
   (130 pruebas BI del frontend).

## Riesgos residuales

- El comportamiento transaccional real (rollback total, perfiles, idempotencia de permisos) depende
  de SQL sin prueba automatizada. Recomendación: una prueba del arnés T6 que fuerce una falla
  después del UPDATE y otra que aplique dos veces seguidas.
- Excepción temporal de picomatch: vence el 2026-12-15. Hoy no se usa, pero si el aviso reaparece
  después de esa fecha, el CI fallará. Hay que quitarla al vencer.
- `frontend/src/pages/tablerosBi/types.ts` es una copia manual del contrato.
- Riesgos de negocio ya documentados en `docs/MODULO_TABLEROS_BI.md`: reordenar cambia el orden en
  que SAG Web muestra los tableros; dar un tablero a un perfil lo da a todo el perfil; el servicio
  de Power BI que se usa para verificar enlaces no está documentado.
- Hoy no hay CSP en el frontend. Si se agrega, debe incluir `frame-src https://app.powerbi.com`.
- La migración 088 y la publicación del API (T9) siguen pendientes y requieren autorización
  explícita. Excluir del commit `frontend/tsconfig.tsbuildinfo`.

## ¿Bloquea la liberación?

**No.** Las brechas 1–3 son de cobertura, no defectos observados. Se recomienda cerrarlas, o
aceptarlas por escrito, antes de producción. Las pruebas de T6 contra la base real mitigan en
parte las brechas 1 y 2.

## Adenda del orquestador — T6-bis (2026-12-10)

Cierra la brecha 1 (CA-08, CA-09 y CA-11 del plan) en `PruebasAsesoresPYA`, con el código compilado del
portal y el mismo arnés de T6 (todo COMMIT se convierte en ROLLBACK; credenciales sin imprimir):

- **CA-09 sin duplicados:** dentro de la misma transacción se ejecutó dos veces la inserción de permisos:
  la primera insertó 4 (2 destinos), la segunda **0**.
- **CA-11 rollback total:** se forzó una falla en el INSERT de permisos después del UPDATE de
  `PowerBiTableros` → respuesta 502 `databaseChanged:false`, `stage:"database"`; la huella de la lista
  quedó igual a la inicial.
- Commits interceptados en total: 3. Nada quedó escrito.

Siguen abiertas, aceptadas por el orquestador como no bloqueantes: brecha 2 (SQL del repositorio de
tipos sin prueba propia; la regla también la impone la tabla con `UNIQUE` y `rowversion`) y brecha 3
(la prueba de contraseña no captura logs; el código BI no tiene llamadas de log).

## Adenda del orquestador — recorrido en el navegador con API simulada (2026-12-10)

Cierra la brecha 5. Vite local (127.0.0.1) con `TablerosBiPage` real, sesión falsa `super_admin` y el API
simulado con `contract-examples.json`; datos ficticios. Resultado:

- Paso 1: «Probar conexión» muestra los 9 chequeos (INF29 en aviso) y «Conexión lista. Todavía no se ha escrito nada en la base.»
- Paso 2: BI Inventarios aparece «— no disponible en esta base»; un enlace con `%3C` se rechaza con «El enlace
  tiene caracteres no permitidos…»; un enlace con host en mayúsculas se acepta y viaja normalizado
  (`https://app.powerbi.com/…`) a `link/check` y a `apply`; aviso de reemplazo para Comercial; chips
  «Contable · Nuevo» y «Comercial · Reemplaza el enlace actual».
- Paso 3: búsqueda por NIT sin puntos (`900123`) y por nombre sin tilde (`gomez`); «Seleccionar todos»
  solo marca los visibles; contador «2 seleccionados».
- Paso 4: resumen con orden final y «2 usuarios → INF › INF2 › INF21, INF25»; «Cancelar» no llamó al API
  (el registro del API simulado tiene **un solo** `apply`, después de «Sí, escribir en la base»), con el
  cuerpo exacto del contrato.
- Después de aplicar y de «Terminar», los cuatro campos de conexión siguen llenos; la contraseña no
  está en `localStorage` ni `sessionStorage`. Sin errores en la consola.

