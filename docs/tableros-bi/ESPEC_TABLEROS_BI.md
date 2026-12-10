# Especificación — Tableros BI y Tipos de tablero BI

Versión 1.2 (2026-12-10; §15 y §16 prevalecen sobre lo anterior). Contrato de código: `api/src/lib/biDashboardContract.ts` (congelado).
Mockup aprobado: `docs/tableros-bi/mockup_tableros_bi.html`. Plan: `docs/tableros-bi/PLAN_TABLEROS_BI.md`.
Ejemplos de respuesta: `docs/tableros-bi/contract-examples.json` (los usan las pruebas de API **y** de frontend).

Toda la arquitectura de conexión y escritura **copia el módulo «Almacenamiento de archivos y logo»**
(`docs/MODULO_LOGO_COMPANIA.md`, `api/src/lib/companyDatabase.ts`, `companyStorageSetup.ts`,
`api/src/functions/companyLogo.ts`, `frontend/src/pages/LogoCompaniaPage.tsx`).

---

## 1. Archivos (propiedad por agente)

### API (Dev API)

| Archivo | Contenido |
|---|---|
| `api/src/lib/companyDatabase.ts` | **Solo** extraer `export async function openGuardedCompanyPool(database, options?: { resolver?, connectFn?, appName? }): Promise<sql.ConnectionPool>` (resolución pública + pool TLS + conector guardado + `pool.connect()` + `databaseErrorMessage` en error). `openWithResolver` la usa. Comportamiento del logo idéntico. |
| `api/src/lib/biDashboardLink.ts` | `normalizeDashboardUrl`, `decodeResourceKey`, `createPowerBiLinkVerifier` (§5) |
| `api/src/lib/biDashboardJson.ts` | `parseDashboardsJson`, `mergeDashboards`, `dashboardsFingerprint`, `formatNit` (§4) |
| `api/src/lib/biDashboardDatabase.ts` | `openBiDashboardDatabase: BiDashboardOpener` (SQL real, §3) |
| `api/src/lib/biDashboardSetup.ts` | `checkBiDatabase`, `listBiUsers`, `applyBiDashboards` (§6) |
| `api/src/lib/biDashboardTypesService.ts` | validación de tipos (§7) sobre `BiDashboardTypeStore` |
| `api/src/lib/biDashboardTypesSqlRepository.ts` | `createBiDashboardTypeSqlStore(): BiDashboardTypeStore` |
| `api/src/functions/biDashboards.ts` | `createBiDashboardHandlers(deps)`, `registerBiDashboardRoutes()`, `authenticateBiRequest` (§8) |
| `api/src/functions/biDashboardTypes.ts` | `createBiDashboardTypeHandlers(deps)`, `registerBiDashboardTypeRoutes()` (§8) |
| `api/src/index.ts` | registrar las dos rutas como se registran las de checklists |
| `api/src/lib/permissionModel.ts` | opciones nuevas (§9) |
| `api/src/lib/rateLimit.ts` | `RATE_LIMIT_POLICIES.biDashboards` = mismos valores que `companyLogo` |
| `migration/sql/088_bi_dashboard_types.sql` + `MANIFEST.sha256` | §10 |

### Frontend (Dev Frontend)

| Archivo | Contenido |
|---|---|
| `frontend/src/pages/tablerosBi/TablerosBiPage.tsx` | asistente (§11) |
| `frontend/src/pages/tablerosBi/TiposTableroBiPage.tsx` | maestro de tipos (§12) |
| `frontend/src/pages/tablerosBi/api.ts`, `types.ts`, `tablerosBi.css` | cliente HTTP y tipos (copia de los del contrato) |
| `frontend/src/pages/tablerosBi/dashboardLink.ts` | copia exacta de `normalizeDashboardUrl` (misma tabla de casos §5) |
| `frontend/src/App.tsx`, `frontend/src/menu.ts` | rutas y menú (§9) |

### QA

`api/src/tests/biDashboard*.test.ts`, `frontend/src/tests/TablerosBi*.test.tsx`,
`frontend/src/tests/TiposTableroBi*.test.tsx`, `docs/tableros-bi/contract-examples.json`.
**Los desarrolladores no editan estos archivos.**

---

## 2. Reglas de negocio

- **RN-01** Conexión: servidor `servidor,puerto`, base, usuario SQL, contraseña (`CompanyDatabaseSchema`). Nada se guarda en el portal; la contraseña vive en memoria de la página y viaja en cada solicitud.
- **RN-02** «Probar conexión» no escribe nada y devuelve los chequeos de §3.2.
- **RN-03** Los tableros actuales se leen de la base.
- **RN-04** El enlace se valida con `normalizeDashboardUrl` (§5) en pantalla y **siempre** en el API.
- **RN-05** Vista previa en `iframe`; verificación contra Power BI solo informativa.
- **RN-06** Un tablero por tipo por aplicación (`typeId` repetido → 400). Si la base ya tiene el tipo: «se reemplaza su enlace».
- **RN-07** Armado y orden del JSON: §4.
- **RN-08** Usuarios: activos con `ss_login_web` (§3.3). Los marcados reciben todos los tipos agregados. `userIds` puede ser vacío.
- **RN-09** Permisos: §3.4. Nunca duplica ni quita.
- **RN-10** Escribe solo `apply`, en una transacción, tras la confirmación en pantalla.
- **RN-11** Tras aplicar, la conexión sigue llena; «Configurar otro tablero con la misma conexión» vuelve al paso 2 tras repetir `database/check`.
- **RN-12** Tipos: §7.
- **RN-13** Seguridad: §13.

---

## 3. Base de la compañía

### 3.1 Objetos requeridos

| Objeto | Columnas usadas |
|---|---|
| `parametros_web` | `PowerBiTableros` |
| `usuarios_permisos_web` | `ka_nl_tercero_usuario, MenuCode, sc_consultar, sc_insertar, sc_modificar, sc_borrar, sc_borrar_linea, sc_anular` |
| `Menu_Web` | `MenuCode` |
| `usuarios` | `ka_nl_tercero, sc_activo, ss_login_web, ka_nl_usuario_perfil` |
| `terceros` | `ka_nl_tercero, sc_nombre, n_nit, sc_digito` |

`missingObjects` lista lo que falte como `"tabla"` (falta la tabla) o `"tabla.columna"`. `parametros_web` y
`parametros_web.PowerBiTableros` se reportan por `hasParametrosWeb`/`hasPowerBiColumn`, no en `missingObjects`.

### 3.2 Chequeos (`checkBiDatabase`), en este orden

| key | error si… (mensaje exacto) | ok |
|---|---|---|
| `connection` | (no aplica: si falla la conexión el endpoint responde error, no chequeos) — si `DB_NAME()` ≠ pedida: «El servidor abrió una base distinta a la solicitada. Revise el nombre de la base de datos.» | «Conexión cifrada a la base {db}.» |
| `parametros_web` | sin tabla: «Esa base no tiene la tabla parametros_web. Revise que sea la base de SAG Web de la compañía.» · sin columna: «La tabla parametros_web no tiene la columna PowerBiTableros: esta base no tiene los tableros BI instalados. Corra primero los scripts web que la crean.» · filas ≠ 1: «parametros_web tiene {n} filas y SAG Web usa una sola. Revise la base: no se cambió nada.» | «parametros_web con la columna PowerBiTableros.» |
| `dashboards_json` | JSON inválido: «La lista de tableros guardada en la base no se puede leer: {detalle}. Corríjala antes de continuar.» (si el chequeo anterior falló: status `error`, «No se pudo leer la lista de tableros.») | «Lista de tableros actual: {n} tablero(s).» |
| `tables` | «Faltan en la base: {lista}. Actualice primero la base con los scripts de SAG Web.» | «Tablas de usuarios, terceros, permisos y menú.» |
| `write_permissions` | «El usuario de SQL no tiene permiso para {actualizar parametros_web / insertar en usuarios_permisos_web} en esa base.» | «El usuario de SQL puede escribir los tableros y los permisos.» |
| `container_menu_codes` | «Faltan las opciones de menú {INF, INF2} en Menu_Web. Corra primero el script de menú de SAG Web.» | «Opciones de menú INF e INF2.» |
| `menu_code:{id}` (una por tipo activo, en orden) | — (nunca error) warn: «No existe la opción de menú {code} ({name}): ese tipo no se podrá escoger en esta base.» | «Opción de menú {code} ({name}).» |

`blocking = checks.some(status === "error")`. Si `blocking`: `dashboards = []` y `fingerprint = ""`.
`types[].available = existingMenuCodes.includes(menuCode)`.

### 3.3 Usuarios

```sql
SELECT TOP (@limitPlusOne) u.ka_nl_tercero AS id, t.sc_nombre AS name, t.n_nit, t.sc_digito,
       LTRIM(RTRIM(u.ss_login_web)) AS email
FROM usuarios u JOIN terceros t ON t.ka_nl_tercero = u.ka_nl_tercero
WHERE u.sc_activo = 'S' AND NULLIF(LTRIM(RTRIM(u.ss_login_web)), '') IS NOT NULL
ORDER BY t.sc_nombre, u.ka_nl_tercero;
```
`truncated = filas > limit` (se devuelven `limit`). `nit = formatNit(n_nit, sc_digito)`; `name` con trim.

### 3.4 Aplicar (una transacción, `SET XACT_ABORT ON`)

1. `SELECT COUNT(*)` y `PowerBiTableros` de `parametros_web WITH (UPDLOCK, HOLDLOCK)`. Filas ≠ 1 → 409 «parametros_web tiene {n} filas…». `dashboardsFingerprint(raw) !== expectedFingerprint` → 409 `{stale:true}` «La lista de tableros de la base cambió desde que la revisó. No se cambió nada: pruebe la conexión de nuevo.»
2. Usuarios: con una tabla de valores parametrizada (`sql.Table` / TVP o `OPENJSON(@ids)` con `WITH (id int '$')`), los `userIds` que **no** cumplan §3.3 → 409 `{invalidUserIds}` «{n} usuario(s) ya no están activos o no tienen correo. Vuelva a cargar la lista.»
3. `menuCodes` que no existan en `Menu_Web` → 409 «Falta la opción de menú {code} en esa base. No se cambió nada.»
4. `UPDATE parametros_web SET PowerBiTableros = @json` → exactamente 1 fila.
5. Si hay usuarios: destinos = `DISTINCT COALESCE(NULLIF(u.ka_nl_usuario_perfil,0), u.ka_nl_tercero)` de esos usuarios; `INSERT usuarios_permisos_web (...) SELECT d.destino, m.MenuCode, 'S','S','S','S','S','S' FROM destinos d CROSS JOIN (SELECT DISTINCT MenuCode FROM Menu_Web WHERE MenuCode IN (codes)) m WHERE NOT EXISTS (SELECT 1 FROM usuarios_permisos_web p WITH (UPDLOCK, HOLDLOCK) WHERE p.ka_nl_tercero_usuario = d.destino AND p.MenuCode = m.MenuCode)`. `permissionsInserted = @@ROWCOUNT`; `targets = COUNT(destinos)` (se devuelve en `ApplyResponse.usersAffected`).
6. Releer `PowerBiTableros`; distinto de `@json` → error 502 «La base de datos no conservó la lista de tableros. No se cambió nada.»
7. `COMMIT`; si no responde → `CommitOutcomeUnknownError`. Cualquier otro error → `ROLLBACK`.

Solo consultas fijas y parametrizadas; nunca texto del usuario concatenado. `appName: "PortalSAGWeb-TablerosBI"`.

---

## 4. JSON de tableros (`biDashboardJson.ts`, funciones puras)

Formato de SAG Web: `[{"id":1,"tipo":"Contable","url":"https://..."}]`.

- `parseDashboardsJson(raw: string | null): { ok: true; items: StoredDashboard[] } | { ok: false; message: string }`
  - `null`, `""` o solo espacios → `{ok:true, items:[]}`.
  - Debe ser un arreglo JSON; cada elemento un objeto con `tipo` string no vacío, `url` string e `id` entero ≥ 1 (número o texto numérico). Si no: `{ok:false, message}` con el motivo (p. ej. «el elemento 2 no tiene tipo»).
  - `id` repetido o `tipo` repetido (sin distinguir mayúsculas, con trim) → `ok:false`.
  - `StoredDashboard = { id: number; tipo: string; url: string; extra: Record<string, unknown> }` (`extra` = otras propiedades, se conservan).
- `dashboardsFingerprint(raw: string | null): string` = SHA-256 hex de `"PowerBiTableros/v1\n" + (raw ?? "")`.
- `mergeDashboards(items, additions: Array<{ jsonType: string; url: string }>, typeOrder: string[])` →
  `{ items, json, actions: Array<{tipo, action}>, orderBefore: string[], orderAfter: string[] }`:
  1. Por cada adición (en el orden recibido): si existe un item con el mismo `tipo` (trim, sin mayúsculas) → reemplaza solo `url`, conserva `id`, `tipo` original y `extra`; acción `replaced`. Si no → nuevo `{id: max(id)+1 (1 si vacío), tipo: jsonType, url}`; acción `added`.
  2. Orden final: primero los items cuyo `tipo` está en `typeOrder` (comparación sin mayúsculas), en el orden de `typeOrder`; después los demás, en su orden original. Orden estable.
  3. `json = JSON.stringify(items.map(i => ({ id: i.id, tipo: i.tipo, url: i.url, ...i.extra })))` — claves `id, tipo, url` primero, sin espacios.
  4. `orderBefore`/`orderAfter` = listas de `tipo`.
- `formatNit(nit: string | number | null, digit: string | null): string` — sin decimales, puntos de miles, `-dígito` si `digit` trim no vacío. `null` → `""`. Ej.: `(900123456,"7")` → `"900.123.456-7"`; `(71345902,null)` → `"71.345.902"`.

---

## 5. Enlace (`biDashboardLink.ts`; copia en `frontend/src/pages/tablerosBi/dashboardLink.ts`)

`normalizeDashboardUrl(raw: string): { url: string; error: string | null }` (igual a `revisar_url_tablero`):

1. Quitar caracteres invisibles (`​-‍﻿⁠`), NBSP→espacio, trim; quitar comillas `"'“”‘’`, `<>` y `«»` de los extremos; quitar todo espacio interno.
2. Vacío → «Pegue el enlace del tablero.»
3. Empieza por `http://` → cambiar a `https://`. No empieza por `https://` → «El enlace debe empezar por https://».
4. Host (sin mayúsculas) no es `powerbi.com` ni termina en `.powerbi.com` → «No es un enlace de Power BI.»
5. Ruta no contiene `/view` seguido de `?`, ni `/reportembed?` (sin mayúsculas) → «Parece el enlace de EDICIÓN del informe. Use el enlace de publicación (el que contiene /view?r=).»
6. `/view?` sin parámetro `r` no vacío → «Le falta el código del informe (r=...).»
7. Contiene `'` → «El enlace no puede tener comillas simples.»
8. OK → `{url, error:null}`.

`decodeResourceKey(url): { k: string; t: string } | null` — `r` en base64 (acepta base64url y sin relleno) con JSON `{k,t}` donde `k` y `t` son GUID. Si no → `null`.

`createPowerBiLinkVerifier(deps?: { fetchJson?: (url, headers) => Promise<{status:number; body:unknown}>; timeoutMs?: number }): LinkVerifier`:
- Formato malo → `{normalizedUrl, formatOk:false, message, reachable:"unknown"}` (sin llamadas de red).
- `decodeResourceKey` null → `{formatOk:true, reachable:"unknown", message:"No se pudo leer el código del enlace para verificarlo."}`.
- `GET https://api.powerbi.com/public/routing/cluster/{t}` → `FixedClusterUri` (debe ser `https://*.analysis.windows.net/`); host del API = mismo host con `-redirect.` → `-api.` (si no contiene `-redirect.`, se usa tal cual).
- `GET https://{apiHost}/public/reports/{k}/modelsAndExploration?preferReadOnlySession=true` con encabezado `X-PowerBI-ResourceKey: {k}`.
  - 200 → `reachable:true`, `reportName` = `exploration.report.displayName` ?? `models[0].displayName` ?? omitido; `message: "Enlace válido."`
  - 401/403/404 → `reachable:false`, `message:"Este enlace no abre ningún tablero. Revise que esté publicado."`
  - cualquier otro caso, error o > `timeoutMs` (5 000) → `reachable:"unknown"`, `message:"No se pudo verificar el enlace con Power BI. Revise la vista previa."`
- Producción: HTTPS con `createGuardedLookup` (solo IP públicas); solo hosts `api.powerbi.com` y `*.analysis.windows.net`; sin redirecciones.

---

## 6. Servicio (`biDashboardSetup.ts`)

Dependencias: `{ openDatabase: BiDashboardOpener; typeStore: BiDashboardTypeStore }`.

- `checkBiDatabase(database, deps): Promise<DatabaseCheckResponse>` — tipos activos de `typeStore.list()`; `inspect([INF, INF2, ...códigos de tipos activos])`; arma §3.2; siempre `close()`. Error de conexión → `databaseErrorMessage` traducido a `BiDashboardError` con `stage:"database"`, `databaseChanged:false`.
- `listBiUsers(database, deps): Promise<UsersResponse>` — `listUsers(BI_LIMITS.maxUsersListed)`.
- `applyBiDashboards(input: ApplyInput, deps): Promise<Omit<ApplyResponse, "auditRecorded">>`:
  1. `typeId` repetido → 400 `stage:"validation"`. Cada URL por `normalizeDashboardUrl`; error → 400 con ese mensaje. Tipos: deben existir y estar activos → si no, 409 `{unavailableTypeIds}`.
  2. `userIds` sin repetir.
  3. Abrir, `inspect`; si hay chequeo bloqueante → 409 `stage:"database"` con el primer mensaje de error. Tipos cuyo código no existe → 409 `{unavailableTypeIds}`.
  4. `parseDashboardsJson(rawJson)`; `mergeDashboards(items, additions, typeOrder = tipos activos ordenados → jsonType)`.
  5. `session.apply({ expectedFingerprint: input.confirmationToken, newJson, userIds, menuCodes: [INF, INF2, ...códigos] })`.
  6. `CommitOutcomeUnknownError` → abrir de nuevo, `readDashboardsRaw()`; si es igual a `newJson` → éxito; si no o falla → 502 `{stage:"commit", databaseChanged:"unknown"}` «No fue posible confirmar si los tableros quedaron guardados (se perdió la conexión al confirmar). Pruebe la conexión de nuevo para revisar el estado antes de reintentar.»
  7. Cualquier otro error → `BiDashboardError` con `databaseChanged:false` y `stage` (`database` o `confirmation` para el 409 stale).
  8. Éxito → `typeStore.markUsed(typeIds)` (si falla, no cambia la respuesta) y devuelve `ApplyResponse` sin `auditRecorded`.

---

## 7. Tipos de tablero (`biDashboardTypesService.ts`)

- `name`: trim, 1–80. `jsonType`: trim, 1–50, sin comillas `"'` ni `\`. `menuCode`: trim, mayúsculas, `^INF\d{1,6}$`, distinto de `INF` e `INF2`.
- Únicos (sin mayúsculas) por `jsonType` y por `menuCode`, entre todos (activos e inactivos) → 409 «Ya existe un tipo con ese texto en la lista o ese código de menú.»
- Editar `jsonType` de un tipo `used` → 409 «Este tipo ya se usó: el texto en la lista no se puede cambiar porque SAG Web dejaría de encontrar los tableros ya escritos.»
- `rowVersion` distinto → 409 «Otra persona cambió este tipo. Recargue la página.»
- `reorder`: `ids` debe ser exactamente el conjunto de ids existentes → si no, 400.
- No hay borrado. Desactivar = `active:false` (sale del asistente).
- Errores de validación → 400 con el mensaje del campo.

---

## 8. HTTP

Copia de `companyLogo.ts`: `authorize` (401/403 + rate limit `biDashboards`), cuerpo máx. 64 KB,
zod `.strict()` (llaves desconocidas → 400 «La solicitud trae datos que no se esperan.»), respuestas con
`Cache-Control: no-store` y `X-Content-Type-Options: nosniff`, errores `BiErrorBody`.
**Nunca** `context.log` del cuerpo.

```ts
createBiDashboardHandlers(deps: {
  authenticate(req): Promise<BiActor | null>;
  rateLimit?(req, actor): Promise<HttpResponseInit | null>;
  openDatabase: BiDashboardOpener;
  typeStore: BiDashboardTypeStore;
  audit: AuditWriter;
  verifyLink: LinkVerifier;
}) => { databaseCheck, users, linkCheck, apply, wizardTypes }   // (req: HttpRequest) => Promise<HttpResponseInit>

createBiDashboardTypeHandlers(deps: {
  authenticate(req): Promise<BiTypesActor | null>;
  store: BiDashboardTypeStore;
  audit: AuditWriter;
}) => { list, create, update, reorder }
```

- Sin actor → 401 `{error:"No autenticado."}`. Sin `canView` → 403 en todos los del asistente; `apply` exige `canView && canApply`. Tipos: `canManageTypes`.
- `apply`: **auditoría previa obligatoria** `bi_dashboards_apply_requested` (si falla → 503 `{stage:"audit", databaseChanged:false}`, sin abrir la base); luego `bi_dashboards_applied` o `bi_dashboards_apply_failed`. Si la final falla → `auditRecorded:false`.
- Metadatos de auditoría: `databaseName` (como `companyName`/`entityId`), `dashboards:[{tipo,action}]`, `userCount`, `permissionsInserted`, `targets`, `stage`/`status` en fallos. **Nunca** servidor, usuario SQL, contraseña ni URL.
- Tipos: auditoría `bi_dashboard_type_created`, `bi_dashboard_type_updated`, `bi_dashboard_types_reordered` (falla de auditoría no revierte).
- Respuestas exitosas: `databaseCheck` 200 `DatabaseCheckResponse`; `users` 200; `linkCheck` 200; `apply` 200 `ApplyResponse`; `wizardTypes` 200 `{types: WizardType[]}` (activos, `available:true`); tipos `list` 200 `TypesResponse`, `create` 201 `BiDashboardType`, `update` 200, `reorder` 200 `TypesResponse`.

---

## 9. Permisos y menú

`permissionModel.ts`:
- Implementación: `option("bi_dashboards", "Tableros BI", "implementation.bi_dashboards", [ACTIONS.view, { id: "apply", label: "Aplicar tableros BI" }])`.
- Configuración: `option("bi_dashboard_types", "Tipos de tablero BI", "configuration.bi_dashboard_types", [{ id: "view", label: "Entrar (ver, crear y editar tipos)" }])`.

Menú: Implementación › «Tableros BI» (`/implementacion/tableros-bi`, `implementation.bi_dashboards.view`, ícono `ChartColumn` de lucide) después de «Checklists»; Configuración › «Tipos de tablero BI» (`/configuracion/tipos-tablero-bi`, `configuration.bi_dashboard_types.view`, ícono `SlidersHorizontal`).

---

## 10. Migración `088_bi_dashboard_types.sql`

Mismo esqueleto que `085` (guardas de base designada, SQL 2019, `sp_getapplock`, transacción, poscondiciones).

```sql
CREATE TABLE implementation.bi_dashboard_types (
  id int IDENTITY(1,1) NOT NULL CONSTRAINT PK_bi_dashboard_types PRIMARY KEY,
  name nvarchar(80) NOT NULL,
  json_type nvarchar(50) COLLATE Modern_Spanish_CI_AI NOT NULL,
  menu_code varchar(30) NOT NULL,
  sort_order int NOT NULL,
  active bit NOT NULL CONSTRAINT DF_bi_dashboard_types_active DEFAULT 1,
  first_used_at datetime2(3) NULL,
  created_by bigint NULL, created_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  updated_by bigint NULL, updated_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  row_version rowversion NOT NULL,
  CONSTRAINT UX_bi_dashboard_types_json UNIQUE (json_type),
  CONSTRAINT UX_bi_dashboard_types_menu UNIQUE (menu_code),
  CONSTRAINT CK_bi_dashboard_types_menu CHECK (menu_code LIKE 'INF[0-9]%'));
```
Semilla idempotente (solo si la tabla está vacía): (BI Contable, Contable, INF21, 1), (BI Comercial, Comercial, INF25, 2), (BI Inventarios, Inventario, INF29, 3).
`GRANT SELECT, INSERT, UPDATE` a `portal_runtime`; `DENY DELETE`.
Permisos: `implementation.bi_dashboards.view`, `implementation.bi_dashboards.apply`, `configuration.bi_dashboard_types.view` → `security.permissions` y `super_admin`.
Re-ejecutable: si la tabla ya existe con las 3 llaves, no hace nada. Agregar la línea a `MANIFEST.sha256`.

---

## 11. Pantalla del asistente (`TablerosBiPage`)

Textos exactos (las pruebas los buscan):

- Título «Tableros BI». Pasos: «Conexión», «Tableros», «Usuarios», «Confirmar».
- **Paso 1**: etiquetas «Servidor y puerto», «Base de datos», «Usuario SQL», «Contraseña» (tipo password). Botón «Probar conexión» → `database/check`; muestra cada chequeo (ícono ok/aviso/error + mensaje). Si `blocking`: aviso «No se puede continuar con esta base. No se escribió nada.» y sin «Continuar». Si no: «Conexión lista. Todavía no se ha escrito nada en la base.» y botón «Continuar». Cambiar cualquier campo invalida la prueba (oculta «Continuar»).
- **Franja** en pasos 2–4: servidor, «Base: {db}», botón «Cambiar conexión» (vuelve al paso 1 sin borrar campos).
- **Paso 2**: «Tableros que ya tiene esta base» (lista de `dashboards` o «Esta base todavía no tiene tableros.»). «Agregar o cambiar un tablero»: select «Tipo de tablero» (vacío al inicio: «Seleccione…»; opciones = `types` en orden; `available:false` → deshabilitada con «— no disponible en esta base»), campo «Enlace para insertar (embed)», botones «Vista previa», «Verificar enlace» y «Agregar».
  - Validación local con `normalizeDashboardUrl` (mismo mensaje). «Vista previa» abre `<iframe title="Vista previa del tablero" src={url}>` y «Cerrar vista previa». «Verificar enlace» → `link/check`: «Enlace válido: {reportName}» / mensaje.
  - Tipo ya agregado en la lista → «Ya agregó un tablero {tipo}. Quítelo de la lista si quiere cambiarlo.» Tipo ya en la base → aviso «La base ya tiene un tablero {tipo}: se le cambiará solo el enlace. Los demás tableros no se tocan.»
  - «Por escribir en la base»: chips «{tipo} · Nuevo» / «{tipo} · Reemplaza el enlace actual» con botón «Quitar».
  - «Continuar» sin tableros → «Agregue al menos un tablero para continuar.»
- **Paso 3**: «¿Qué usuarios tendrán acceso?» + «Los que marque tendrán acceso a todos los tableros que agregó en el paso anterior:» + chips. Carga `users` al entrar (una vez por conexión probada). Buscador con placeholder «Buscar por nombre, NIT / cédula o correo» (sin tildes, sin puntos, sin mayúsculas). Tabla: casilla, «Nombre completo», «NIT / cédula», «Correo». Casilla del encabezado «Seleccionar todos» (los visibles). Contador «{n} seleccionados». Si `truncated`: «Se muestran los primeros 5.000 usuarios. Use el buscador.» Nota: «Solo usuarios activos y con correo. Si alguien usa un perfil, el permiso se le da al perfil.»
- **Paso 4**: «Revise antes de aplicar»: base, tableros (Nuevo / Reemplaza el enlace actual), orden final esperado, «{n} usuarios → INF › INF2 › {códigos}» o «No marcó usuarios: solo se escriben los enlaces». Botón «Aplicar en la base» abre diálogo `role="dialog"` «¿Escribir en la base de datos?» con el resumen, «Cancelar» (no llama al API) y «Sí, escribir en la base» → `apply`.
  - Éxito: «Listo. {n} tablero(s) escritos y {m} permiso(s) nuevos.» + aviso si `auditRecorded:false`; botones «Terminar» (vuelve al paso 1 con los campos llenos) y «Configurar otro tablero con la misma conexión» (repite `database/check` y va al paso 2 con lista vacía y sin selección).
  - 409 `stale` → mensaje + vuelve a probar la conexión. 409 `invalidUserIds` → desmarca esos usuarios, recarga la lista y muestra el mensaje. 502 `databaseChanged:"unknown"` → mensaje fijo, sin reintento automático.
- Los campos de conexión **nunca** se limpian por la página. La contraseña no se guarda en `localStorage`/`sessionStorage`.
- Sin permiso `apply`: «Aplicar en la base» deshabilitado con «No tiene permiso para aplicar tableros BI.»

## 12. Pantalla de tipos (`TiposTableroBiPage`)

Título «Tipos de tablero BI». Tabla ordenada: «Orden» (botones «Subir»/«Bajar» → `PUT order`), «Nombre en el portal», «Tipo en la lista», «Código de menú», «Activo» (casilla → `PATCH`), «Editar». Formulario «Nuevo tipo» / «Editar {name}» con «Nombre en el portal», «Tipo en la lista», «Código de menú», «Guardar tipo». Si `used`: «Tipo en la lista» deshabilitado con «Ya hay tableros escritos con este tipo: este texto no se puede cambiar.» Mensajes de error del API visibles. Nota al pie: «Un tipo no se borra: se desactiva.»

## 13. Seguridad

- Contraseña y servidor: nunca en logs, auditoría, respuestas, almacenamiento del navegador ni mensajes de error.
- Conexión: la del logo (TLS validado, `guardTdsSocket`, IP públicas, sin instancias con nombre, 15 s, pool de 1).
- Solo SQL fijo y parametrizado. `jsonType`/`menuCode` entran como parámetros.
- Backend autoriza siempre. Rate limit en los cinco endpoints del asistente.
- Verificación de enlace: solo hosts de Power BI, IP públicas, sin redirecciones, 5 s.
- Las URL de tableros no se auditan.

---

## 14. Criterios de aceptación

| CA | Criterio | Nivel |
|---|---|---|
| CA-01 | Sin `view`: 403 en los 5 endpoints del asistente; sin menú ni ruta. | API + front |
| CA-02 | Sin `apply`: `apply` 403; botón deshabilitado con el texto de §11. | API + front |
| CA-03 | `database/check` y `users` nunca llaman `apply` de la sesión; siempre `close()`. | API |
| CA-04 | Cada error de §3.2 produce su mensaje y `blocking:true`, `fingerprint:""`. | API |
| CA-05 | Código de tipo faltante → `warn`, `available:false`, no bloquea; en pantalla opción deshabilitada. | API + front |
| CA-06 | Tabla de casos de `normalizeDashboardUrl` (≥ 12 casos) igual en API y frontend. | API + front |
| CA-07 | `mergeDashboards`: reemplazo en su lugar, `max+1`, orden por `typeOrder`, desconocidos al final, ids y `extra` intactos, `json` exacto. | API |
| CA-08 | `parseDashboardsJson`: null/vacío, inválido, no arreglo, sin tipo, id repetido, tipo repetido. | API |
| CA-09 | `apply` envía a la sesión `menuCodes = [INF, INF2, códigos]`, `userIds` sin repetir y el `newJson` esperado. | API |
| CA-10 | Huella distinta → 409 `stale`, `databaseChanged:false`, `stage:"confirmation"`. | API |
| CA-11 | Error de la sesión durante `apply` → `databaseChanged:false`; tipos no marcados como usados. | API |
| CA-12 | COMMIT incierto: relectura igual → 200; distinta o falla → 502 `databaseChanged:"unknown"`. | API |
| CA-13 | Auditoría previa falla → 503 y `openDatabase` no se llama. Ninguna llamada de auditoría contiene contraseña, servidor ni URL. | API |
| CA-14 | `invalidUserIds` y `unavailableTypeIds` → 409 con las listas. | API |
| CA-15 | `typeId` repetido, URL inválida, llaves de más → 400. | API |
| CA-16 | `formatNit` y respuesta de `users` con la forma del contrato. | API |
| CA-17 | Verificador de enlace: 200 / 401 / 404 / 500 / timeout / llave ilegible → `reachable` correcto, sin red si el formato es malo. | API |
| CA-18 | Tipos: validación, duplicados, `used` bloquea `jsonType`, `rowVersion`, `reorder` incompleto → 400, 403 sin permiso, auditoría. | API |
| CA-19 | Pruebas del logo verdes sin editarlas. | API + front |
| CA-20 | Asistente: no avanza sin probar conexión; `blocking` impide continuar; cambiar un campo invalida la prueba. | front |
| CA-21 | Paso 2: validación local, tipo repetido, aviso de reemplazo, quitar, «Continuar» sin tableros, iframe de vista previa. | front |
| CA-22 | Paso 3: búsqueda por nombre (sin tildes), NIT (sin puntos) y correo; seleccionar todos solo los visibles; contador. | front |
| CA-23 | Paso 4: el diálogo aparece; «Cancelar» no llama a `apply`; «Sí» envía el cuerpo exacto del contrato. | front |
| CA-24 | Después de aplicar los campos de conexión siguen llenos; «Configurar otro…» repite `database/check` y vuelve al paso 2. | front |
| CA-25 | 409 stale / invalidUserIds / 502 unknown se muestran como dice §11. | front |
| CA-26 | La contraseña nunca va a `localStorage`/`sessionStorage`. | front |
| CA-27 | Pantalla de tipos: lista, crear, editar, `used` deshabilita, subir/bajar llama `order`, desactivar llama `PATCH`. | front |
| CA-28 | Contrato cruzado: los ejemplos de `contract-examples.json` pasan los tipos del API (prueba de API) y la pantalla los muestra (prueba de front). | API + front |
| CA-29 | Migración 088: guardas, re-ejecutable, semilla de 4 (§16.1), permisos a `super_admin`, en el MANIFEST (prueba estática del texto). | API |
| CA-30 | `npm run build` (api y frontend) sin errores. | ambos |

---

## 15. Aclaraciones v1.1 (prevalecen sobre lo anterior)

**API**
1. `biDashboardTypesService.ts` exporta `createBiDashboardTypesService(store: BiDashboardTypeStore)` con `list()`, `create(input, actor)`, `update(id, input, actor)`, `reorder(ids, actor)`. El **servicio** valida campos (§7) y normaliza (trim, `menuCode` en mayúsculas); el **store SQL** hace cumplir duplicados, `rowVersion` y «tipo usado» (con los mensajes de §7) dentro de su transacción. Mensajes de campo: «Escriba el nombre en el portal (máximo 80 caracteres).», «Escriba el tipo en la lista (máximo 50 caracteres, sin comillas).», «El código de menú debe ser INF seguido de números (por ejemplo INF30) y no puede ser INF ni INF2.»
2. `fingerprint` = `dashboardsFingerprint(raw)` con el prefijo de §4 (el comentario del contrato se corrigió).
3. `normalizeDashboardUrl` con error devuelve en `url` el texto tras la limpieza del paso 1 (y el cambio http→https si ya ocurrió). La limpieza de comillas/`<>`/«» de los extremos se repite hasta que no quede ninguna (como `strip`).
4. GUID = cualquier hexadecimal 8-4-4-4-12 (sin exigir versión RFC). `decodeResourceKey` ignora propiedades de más (`"c":4`).
5. Listas dentro de mensajes: elementos unidos por `", "` (p. ej. «Faltan en la base: usuarios.ss_login_web, terceros.sc_digito.»). Si faltan las dos escrituras: «El usuario de SQL no tiene permiso para actualizar parametros_web ni para insertar en usuarios_permisos_web en esa base.»
6. COMMIT incierto resuelto como éxito: `permissionsInserted: 0`, `usersAffected: 0` y además `commitVerified: true` no se agrega (el contrato no cambia); la pantalla muestra el mensaje normal.
7. Cuerpo > 64 KB → **413** «La solicitud es demasiado grande.».
8. Confirmado: el JSON escrito lleva la URL normalizada; cuerpo inválido → 400 **antes** de la auditoría previa; 401/403/429 también con `no-store`; rate limit después de autenticar.
9. `authenticateBiRequest` copia `authenticateChecklistTemplateRequest`: `canView`/`canApply` con `hasPermissionWithRoleDefinitions`; `super_admin` tiene todo vía sus permisos.

**Frontend**
10. Las dos páginas se exportan con `export default`. `dashboardLink.ts` exporta `normalizeDashboardUrl` con nombre.
11. Select «Tipo de tablero» nativo: texto de la opción = `name` (p. ej. «BI Contable»), `value` = `id`. En chips, avisos y mensajes `{tipo}` = `jsonType` (p. ej. «Contable»).
12. El aviso de reemplazo aparece al pulsar «Agregar».
13. Resumen de permisos: «{n} usuarios → INF › INF2 › INF21, INF25» (códigos unidos por `", "`).
14. 409 `invalidUserIds`: la pantalla vuelve al paso 3, desmarca esos ids, recarga la lista y muestra el mensaje.
15. Pasos 2–4 tienen botón «Atrás». En la tabla de tipos cada fila tiene un botón «Editar»; «Subir», «Bajar» y «Quitar» son botones con ese nombre accesible.
16. «Verificar enlace» envía a `link/check` la URL ya normalizada.
17. `auditRecorded:false` → aviso «Los tableros se aplicaron, pero no se pudo registrar la auditoría. Avise a un administrador.»
18. `frontend/src/permissionModel.ts` (si existe un catálogo de permisos en el frontend) es del Dev Frontend: agregar las mismas 3 llaves de §9.
19. En `databaseCheckBlocking` Inventario `available:true` es correcto (ese ejemplo solo prueba el bloqueo). Ganan los textos de la ESPEC sobre los del mockup.

---

## 16. Cambios v1.2 (revisión de seguridad + decisión de Juan Camilo, prevalecen)

1. **Semilla de tipos = 4** (Juan Camilo, 2026-12-10; Shapethy queda fuera): (BI Contable, `Contable`, `INF21`, 1), (BI Comercial, `Comercial`, `INF25`, 2), (BI Citas, `Citas`, `INF26`, 3), (BI Inventarios, `Inventario`, `INF29`, 4). Evidencia: en `Menu_Web` de la base de pruebas `INF26` = «BI Citas» con `MenuMethod = Index?code=Citas`.
2. **Enlace (hallazgo M1)** — `normalizeDashboardUrl`, además de §5/§15.3:
   - Tras la limpieza, rechazar cualquier carácter fuera de `A-Za-z0-9-._~:/?#[]@!$&()*+,;=%` (en particular `"`, `<`, `>`, `\`, `` ` ``, `{`, `}`, `|`, `^` y todo carácter de control) → «El enlace tiene caracteres no permitidos. Cópielo de nuevo desde Power BI.» (la comilla simple conserva su mensaje propio de §5 paso 7, que se evalúa antes).
   - Analizar con `new URL()`: con usuario/contraseña o puerto explícito → «No es un enlace de Power BI.»
   - Las reglas de `/view?` y `/reportEmbed?` se evalúan sobre `pathname` (+ que exista query), nunca sobre el fragmento `#`. `r` se busca en `searchParams`.
   - El valor devuelto y guardado es `parsed.href`.
   - Mismo cambio en `frontend/src/pages/tablerosBi/dashboardLink.ts`; nuevos casos en `docs/tableros-bi/url-cases.json`.
3. **`jsonType` (hallazgo B1)**: solo letras (incluye tildes y ñ), dígitos, espacio y `-_.()`, 1–50 → si no, el mensaje de §15.1.
4. **COMMIT incierto (hallazgo B3)**: si `newJson` es igual al JSON leído al inicio, la relectura no prueba nada → 502 `databaseChanged:"unknown"` aunque coincida.
5. Aceptados sin cambio (se documentan en el módulo): B2 (quien administra tipos define códigos `INF…`; la confirmación del paso 4 ya muestra los códigos), B4 (cuota de solicitudes compartida, como el logo), B5 (bloqueo de rango en `usuarios_permisos_web` durante la transacción), I1–I6.
6. **Menú (corrige §9)**: «Tableros BI» va **justo antes** de «Checklists» en Implementación, y «Tipos de tablero BI» **justo antes** de «Checklists» en Configuración. Motivo: la prueba vigente CA-38 de Checklists (`ChecklistNavigation.test.tsx`) exige que Checklists sea la última opción de ambos módulos; así coincide además con el orden del catálogo de permisos.

## 17. Cambios v1.3 (segunda revisión de seguridad, prevalecen)

1. **Enlace (M-1)**: además de §16.2, rechazar `%22`, `%27`, `%3C`, `%3E`, `%5C`, `%60` (sin distinguir mayúsculas), en el texto limpio y en `parsed.href`, con el mensaje de caracteres no permitidos (la comilla simple literal conserva su mensaje). Motivo: el ERP podría decodificarlos.
2. **Host (L-2)**: el `hostname` analizado debe cumplir `^[a-z0-9.-]+$` y no contener `..` → si no, «No es un enlace de Power BI.»
3. **`jsonType` (L-1)**: se normaliza a NFC; solo letras latinas (`A-Z`, `a-z`, `ÁÉÍÓÚÜÑ`, minúsculas), dígitos, espacio y `-_.()`; debe empezar por letra o dígito. Mismo control en la pantalla de tipos.
4. Aceptados sin cambio: I-1 (`r` sin distinguir mayúsculas, igual que `revisar_url_tablero`), I-2 (rutas `*/view` bajo powerbi.com), I-3 (tras un COMMIT incierto confirmado, conteos en 0).

