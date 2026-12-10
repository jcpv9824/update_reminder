# Plan — Tableros BI (Implementación) y Tipos de tablero BI (Configuración)

Estado: **v2, para aprobación** (2026-12-10). No se toca código hasta que Juan Camilo lo apruebe.
Mockup aprobado: [mockup_tableros_bi.html](mockup_tableros_bi.html).

## 0. Decisiones de Juan Camilo (2026-12-10)

| # | Decisión |
|---|---|
| D1 | Sin índice ni cliente. La opción abre directo el asistente; lo aplicado queda en la Auditoría del portal. |
| D2 | Tableros actuales se leen **de la base de la compañía**, nunca de algo guardado en el portal. |
| D3 | Paso 3 = «Usuarios». Sin columna «Ya tiene». Los marcados reciben **todos** los tableros agregados en el paso 2. |
| D4 | Se escribe **solo en el paso 4**, tras un aviso de confirmación. |
| D5 | Al probar la conexión se revisa que existan la tabla/columna y los códigos de menú; si falta, se dice qué falta. |
| D6 | Usuarios: solo **activos con correo**. El correo es `usuarios.ss_login_web`. |
| D7 | Tipos de tablero: maestro en Configuración, **precargado** con Contable/`INF21`, Comercial/`INF25`, Inventario/`INF29`; editable, con orden y código de menú. |
| D8 | El orden del maestro **ordena el selector, ubica los tableros nuevos y reordena los que ya están en la base**. |
| D9 | Permisos: Tableros BI = `ver` y `aplicar`; Tipos de tablero BI = `ver` (entrar, crear y editar). |
| D10 | Arquitectura, seguridad y diseño: **copiar el módulo «Almacenamiento de archivos y logo»**. |
| D11 | Verificación del enlace contra Power BI: solo ayuda, nunca bloquea. |
| D12 | Pruebas contra base real: solo `PruebasAsesoresPYA`. |

## 1. Qué se entrega

1. **Implementación › Tableros BI** (`/implementacion/tableros-bi`): asistente Conexión · Tableros · Usuarios ·
   Confirmar. Escribe en la base de la compañía (1) `parametros_web.PowerBiTableros` y (2)
   `usuarios_permisos_web`, en **una transacción**.
2. **Configuración › Tipos de tablero BI** (`/configuracion/tipos-tablero-bi`): maestro de tipos.
3. Permisos en Usuarios y Roles, auditoría, pruebas y `docs/MODULO_TABLEROS_BI.md`.

Fuera de alcance: historial propio, conectar la base a Power BI, crear opciones en `Menu_Web`, quitar
tableros o permisos.

## 2. Reutilizar el módulo de logo (D10)

Fuente: `docs/MODULO_LOGO_COMPANIA.md` y su código en `origin/main`.

| Pieza del logo | Uso en Tableros BI |
|---|---|
| `companyDatabase.ts`: `CompanyDatabaseSchema`, `parseServer`, TLS con certificado validado, `createGuardedSqlConnector`, `guardTdsSocket`, pool de 1 conexión, 15 s, `databaseErrorMessage` | **Se reutiliza.** Se extrae solo la apertura del pool a `openGuardedCompanyPool`, sin cambiar el comportamiento del logo. |
| `outboundGuard.ts` | Igual (solo IP públicas, sin instancias con nombre). |
| `companyLogo.ts` (HTTP): `authorize` (permiso + rate limit), zod `.strict()`, `failure`, `no-store`, nunca registrar el cuerpo | Mismo esqueleto en `biDashboards.ts`. |
| `configurationFingerprint` + 409 `confirmationToken`/`stale` | Huella SHA-256 del `PowerBiTableros` leído. |
| Transacción `UPDLOCK, HOLDLOCK` → comparar huella → escribir → releer y verificar → `COMMIT` | Igual, con las dos escrituras dentro. |
| `CommitOutcomeUnknownError` → revisión con conexión nueva → 502 `databaseChanged:"unknown"` | Igual. |
| Errores con `stage` y `databaseChanged:false` | Igual. |
| Auditoría previa obligatoria (si falla: 503, no se toca nada), luego final; `auditRecorded:false` | Igual. |
| `RATE_LIMIT_POLICIES.companyLogo` | `biDashboards` con los mismos valores. |
| `LogoCompaniaPage.tsx`: trim, sin espacios, `AvisoFlotante`, contraseña solo en memoria | Igual; los campos de conexión **no se borran** al aplicar. |

**Compuerta:** las pruebas del logo (`companyStorageSetup.test.ts`, `sqlTlsGuard.test.ts`,
`companyLogo.test.ts`, `LogoCompaniaPage.test.tsx`) pasan **sin editarlas** después de la extracción.

## 3. Datos que se leen y escriben en la base de la compañía (mismo esquema en todas)

**Usuarios (paso 3)** — un usuario es una fila de `usuarios`; su tercero da nombre y NIT:

```sql
SELECT u.ka_nl_tercero              AS id,      -- llave que viaja al aplicar
       t.sc_nombre                  AS nombre,
       t.n_nit, t.sc_digito,                    -- NIT / cédula (+ dígito de verificación si existe)
       LTRIM(RTRIM(u.ss_login_web)) AS correo,  -- D6
       u.ka_nl_usuario_perfil
FROM usuarios u
JOIN terceros t ON t.ka_nl_tercero = u.ka_nl_tercero
WHERE u.sc_activo = 'S'
  AND NULLIF(LTRIM(RTRIM(u.ss_login_web)), '') IS NOT NULL;
```

- NIT: `terceros.n_nit` (decimal) llega por `usuarios.ka_nl_tercero = terceros.ka_nl_tercero`; se muestra
  con puntos de miles y `-dígito` si `sc_digito` tiene valor.
- El navegador envía solo `ka_nl_tercero`. El API **vuelve a filtrar** con la misma condición dentro de la
  transacción; un id que ya no cumpla → 409 con la lista, sin escribir.

**Tableros**: `SELECT PowerBiTableros FROM parametros_web WITH (UPDLOCK, HOLDLOCK)` (exactamente una fila)
→ `UPDATE parametros_web SET PowerBiTableros = @json`.

**Permisos** (por cada destino y cada código `INF`, `INF2` y el de cada tipo agregado):

```sql
-- destino = COALESCE(NULLIF(u.ka_nl_usuario_perfil, 0), u.ka_nl_tercero)
INSERT INTO usuarios_permisos_web (ka_nl_tercero_usuario, MenuCode, sc_consultar, sc_insertar,
       sc_modificar, sc_borrar, sc_borrar_linea, sc_anular)
SELECT d.destino, m.MenuCode, 'S','S','S','S','S','S'
FROM @destinos d CROSS JOIN Menu_Web m
WHERE m.MenuCode IN (@codigos)
  AND NOT EXISTS (SELECT 1 FROM usuarios_permisos_web p WITH (UPDLOCK, HOLDLOCK)
                  WHERE p.ka_nl_tercero_usuario = d.destino AND p.MenuCode = m.MenuCode);
```

Consultas fijas y parametrizadas (tabla de valores con parámetros, sin concatenar).

## 4. Reglas de negocio

- **RN-01 Conexión**: servidor `servidor,puerto`, base, usuario SQL, contraseña. Nada se guarda en el portal.
- **RN-02 Revisión al conectar** (no escribe): lista de chequeos con estado ok/aviso/error.
  Bloquea: falta `parametros_web`, la columna `PowerBiTableros`, la fila única, `usuarios_permisos_web`,
  `Menu_Web`, `usuarios`/`terceros` o sus columnas usadas; faltan `INF`/`INF2` en `Menu_Web`; JSON actual
  ilegible; el usuario SQL no puede `UPDATE parametros_web` o `INSERT usuarios_permisos_web`.
  No bloquea: falta el código de un tipo → ese tipo sale deshabilitado («no disponible en esta base»).
  Cada mensaje dice qué falta y qué hacer (p. ej. «corra primero los scripts web que crean…»).
- **RN-03 Tableros actuales** leídos de la base (D2).
- **RN-04 Enlace** validado con las reglas de `revisar_url_tablero`: limpiar invisibles, comillas, `<>`,
  «», espacios; `http`→`https`; `powerbi.com`; `/view?` o `/reportEmbed?` (si no: «Parece el enlace de
  EDICIÓN…»); `r=`; sin comilla simple. Función pura compartida; el API siempre revalida.
- **RN-05 Vista previa** en `iframe` (CSP del frontend: `frame-src https://app.powerbi.com`).
  **Verificación** (D11): el API decodifica `r`, consulta Power BI con la llave y devuelve el nombre del
  informe o «este enlace no abre ningún tablero»; si el servicio no responde: «no se pudo verificar», sin
  bloquear. Salida solo a `*.powerbi.com` / `*.analysis.windows.net` e IP públicas.
- **RN-06** Un tablero por tipo en la configuración. Tipo ya existente en la base → «se reemplaza su enlace».
- **RN-07 Armado del JSON** (función pura): `[{"id":N,"tipo":"<tipo en la lista>","url":"..."}]`.
  1. Partir de la lista actual (`NULL`/vacío = `[]`; inválida = bloquea, RN-02).
  2. Mismo tipo (comparación exacta tras trim, sin distinguir mayúsculas) → cambia solo `url`; conserva `id`.
  3. Tipo nuevo → `id = max(id)+1` (1 si vacía).
  4. **Ordenar (D8)** por el orden del maestro; los tipos que no estén en el maestro van al final en su
     orden original. Los `id` no cambian.
  5. El paso 4 muestra el orden antes → después.
- **RN-08 Usuarios** (D3, D6): consulta de §3; buscador único por nombre, NIT o correo (sin tildes ni
  puntos); seleccionar todos (los visibles) o uno a uno; contador. Puede no marcarse ninguno.
- **RN-09 Permisos**: §3. Nunca duplica ni quita. Nota visible: «Si alguien usa un perfil, el permiso se
  le da al perfil».
- **RN-10 Escritura** solo tras el aviso del paso 4; una transacción; si algo falla no queda nada.
- **RN-11** Al terminar los campos de conexión siguen llenos; «Configurar otro tablero con la misma
  conexión» vuelve al paso 2 con la lista releída de la base.
- **RN-12 Tipos** (tabla del portal): nombre en el portal, tipo en la lista, código de menú `^INF\d+$`,
  orden, activo. Únicos por tipo y código. No se borran: se desactivan. El «tipo en la lista» se bloquea
  cuando ya se usó en un aplicar exitoso (`first_used_at`). Concurrencia con `rowversion`.
- **RN-13 Seguridad**: nunca se registra, audita ni devuelve servidor ni contraseña; las URL no van a
  auditoría. Auditoría: quién, cuándo, base, tipos (agregado/reemplazado), usuarios y permisos insertados.

## 5. Contrato (se congela en T1 como archivo TypeScript)

Permisos (`permissionModel.ts`, D9): `implementation.bi_dashboards` → `view`, `apply`;
`configuration.bi_dashboard_types` → `view`. El backend autoriza siempre; el menú solo oculta.

| Método | Ruta | Permiso | Cuerpo | Respuesta |
|---|---|---|---|---|
| POST | `/api/implementation/bi-dashboards/database/check` | view | `database` | `{ databaseName, checks[{key,status,message}], blocking, dashboards[{id,tipo,url}], fingerprint, types[{id,name,jsonType,menuCode,sortOrder,available}] }` |
| POST | `/api/implementation/bi-dashboards/users` | view | `database` | `{ users[{id,name,nit,email}], truncated }` (tope 5 000) |
| POST | `/api/implementation/bi-dashboards/link/check` | view | `url` | `{ normalizedUrl, formatOk, message?, reportName?, reachable: true\|false\|"unknown" }` |
| POST | `/api/implementation/bi-dashboards/apply` | apply | `database`, `dashboards[{typeId,url}]` (≥1), `userIds[]`, `confirmationToken` | `{ databaseChanged, dashboards[{tipo,action}], orderBefore[], orderAfter[], permissionsInserted, usersAffected, auditRecorded }`; 409 `stale` / usuarios no válidos; errores con `stage` |
| GET | `/api/configuration/bi-dashboard-types` | config view | — | lista ordenada |
| POST, PATCH | `/api/configuration/bi-dashboard-types[/{id}]` | config view | campos + `rowVersion` | 409 duplicado / concurrencia / tipo ya usado |
| PUT | `/api/configuration/bi-dashboard-types/order` | config view | `ids[]` | lista ordenada |

Migración portal `088_bi_dashboard_types.sql` (aditiva, re-ejecutable, SQL Server 2019): tabla
`bi_dashboard_types` + semilla de los 3 tipos + permisos nuevos.

## 6. Criterios de aceptación (base; T1 los completa)

CA-01 Sin permiso `view` → 403 en todos los endpoints y sin opción en el menú. ·
CA-02 Sin `apply` → 403 en `apply`, botón deshabilitado. ·
CA-03 «Probar conexión» no escribe nada (prueba con sesión espía). ·
CA-04 Falta columna/tabla → bloquea con el mensaje de qué falta. ·
CA-05 Falta el código de un tipo → tipo deshabilitado, no bloquea. ·
CA-06 Enlace de edición rechazado con el mensaje correcto; los 8 casos de `revisar_url_tablero`. ·
CA-07 JSON: reemplazo en su lugar, agregado con max+1, reordenado por el maestro, ids intactos, tipos
desconocidos al final. ·
CA-08 Solo activos con `ss_login_web` no vacío; NIT y nombre del tercero. ·
CA-09 Permisos con `INF`, `INF2` y código; al perfil si lo hay; sin duplicados en dos aplicaciones seguidas. ·
CA-10 Cambio de la base entre revisar y aplicar → 409 `stale`, nada escrito. ·
CA-11 Falla en permisos tras escribir el JSON → rollback total. ·
CA-12 COMMIT incierto → 502 `databaseChanged:"unknown"`. ·
CA-13 Auditoría previa falla → 503 y nada escrito; auditoría sin contraseña ni URL. ·
CA-14 Campos de conexión siguen llenos tras aplicar; «otro tablero» vuelve al paso 2 con datos releídos. ·
CA-15 Aviso de confirmación antes de aplicar; «Cancelar» no llama al API. ·
CA-16 Tipos: semilla de 3; duplicado rechazado; «tipo en la lista» bloqueado si ya se usó; desactivar lo
saca del selector. ·
CA-17 Pruebas del logo verdes sin editarlas. ·
CA-18 Ninguna respuesta, log ni auditoría contiene la contraseña (prueba que la busca).

## 7. Equipo

- **Orquestador = Claude** (sesión principal). Un subagente no puede delegar, así que la orquestación no se
  delega. Congela el contrato, reparte, integra, marca cada tarea con evidencia y habla con Juan Camilo.
- **QA** (subagente): pruebas por CA **antes** del código; verificación final.
- **Dev API** y **Dev Frontend** (subagentes en paralelo, archivos disjuntos): pasan las pruebas de QA
  **sin modificarlas**; si una prueba parece mal, la reportan y decide el orquestador.
- **Seguridad** (subagente adversario, arranca sin el historial de los demás): revisa el diff completo.

**Cada brief lleva** (lección de `AGENTS.md`): ruta del worktree, archivos que puede editar y los que no,
el contrato TypeScript, la lista exacta de archivos fuente a leer, los CA que le tocan, comandos de
verificación y la evidencia a entregar. Nadie ve credenciales: las pruebas usan sesiones falsas.

Todo en un **worktree limpio desde `origin/main`**, rama `feature/tableros-bi`. El checkout principal no se
toca.

## 8. Tareas

| # | Tarea | Quién | Depende | Evidencia |
|---|---|---|---|---|
| T0 | Worktree y rama; `npm ci`; build y pruebas base | Orquestador | aprobación | salida verde de la base |
| T1 | `ESPEC_TABLEROS_BI.md` (RN + CA completos) y `api/src/lib/biDashboardContract.ts` (DTOs, rutas, códigos de error) | Orquestador | T0 | archivos |
| T2a | Pruebas API (CA-01…13, 16…18) con sesión SQL falsa | QA | T1 | pruebas en rojo esperado |
| T2b | Pruebas frontend (CA-01, 02, 05, 06, 14, 15, 16) | QA | T1 | ídem |
| T3a | API: `openGuardedCompanyPool`, `biDashboardLink.ts`, `biDashboardJson.ts`, `biDashboardSetup.ts`, `functions/biDashboards.ts`, `biDashboardTypes*`, migración 088, permisos, rate limit | Dev API | T2a | T2a verde + logo verde + `npm run build` |
| T3b | Frontend: `TablerosBiPage`, `TiposTableroBiPage`, `api.ts`, menú, rutas, CSP | Dev Front | T2b | T2b verde + build |
| T4 | Integración, **prueba cruzada del contrato** API↔front, suites completas con los agentes detenidos | Orquestador | T3a, T3b | salida de `npm test` y `npm run build` (api y frontend) |
| T5 | Revisión de seguridad adversaria | Seguridad | T4 | informe; hallazgos corregidos o aceptados por escrito |
| T6 | Prueba real en `PruebasAsesoresPYA` (§9) | Orquestador | T5 | salida del arnés |
| T7 | Verificación final: matriz CA → evidencia; recorrido en el navegador con API simulada; `npm run security:audit` | QA | T6 | matriz |
| T8 | `docs/MODULO_TABLEROS_BI.md`; commit en la rama (rutas exactas) | Orquestador | T7 | commit |
| T9 | Push, PR, migración 088 en producción, publicar API | **Requiere autorización explícita** (Claude o Codex) | T8 | — |

Paralelo: T2a‖T2b y T3a‖T3b.

## 9. Prueba contra base real (D12)

- Solo `PruebasAsesoresPYA`. Hoy **no hay acceso**: falta
  `SAG_Pruebas_Portatil_2026-12-07/herramientas/sql/.env.ambiente` (se copia de `.env.ambiente.plantilla`
  y lo llena Juan Camilo). Sin él, T6 queda pendiente y se informa; lo demás no se bloquea.
- Revisión y usuarios: con el conector del portal, solo lectura.
- Aplicar: arnés que corre las mismas sentencias del portal **dentro de una transacción que siempre termina
  en ROLLBACK** y muestra el JSON y los permisos que habría escrito.
- Credenciales leídas del archivo sin imprimirlas. Si el certificado del servidor no es válido para su
  nombre, el portal lo rechaza por diseño: se informa, no se debilita.

## 10. Riesgos

- Reordenar (D8) cambia el orden en que SAG Web muestra los tableros ya existentes: es lo pedido; el paso 4
  lo muestra antes de aplicar.
- El servicio de Power BI para verificar enlaces no está documentado (solo ayuda).
- Dar un tablero a un usuario con perfil lo da a todos los del perfil (regla ya aceptada).
- Bases con tablas o vistas viejas: RN-02 bloquea sin escribir.
