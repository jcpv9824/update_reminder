# Implementación → Tableros BI · Configuración → Tipos de tablero BI

Configura los tableros de Power BI de una compañía de SAG Web **directamente en su base**:
escribe la lista de tableros (`parametros_web.PowerBiTableros`) y da permiso a los usuarios
(`usuarios_permisos_web`) en **una sola transacción**. Se puede repetir las veces que haga
falta. No tiene historial propio: lo aplicado queda en la Auditoría del portal.

Especificación completa: [tableros-bi/ESPEC_TABLEROS_BI.md](tableros-bi/ESPEC_TABLEROS_BI.md)
(v1.3). Plan y decisiones: [tableros-bi/PLAN_TABLEROS_BI.md](tableros-bi/PLAN_TABLEROS_BI.md).

## Pantalla del asistente (`/implementacion/tableros-bi`)

1. **Conexión:** servidor y puerto (`servidor,puerto`), base, usuario SQL y contraseña.
   «Probar conexión» **no escribe nada**: revisa que existan `parametros_web` con
   `PowerBiTableros` (una sola fila y JSON legible), `usuarios`, `terceros`,
   `usuarios_permisos_web` y `Menu_Web` con sus columnas, los códigos de menú `INF` e `INF2`
   y el permiso del usuario SQL para escribir. Si algo falta, dice qué y no deja seguir. Si
   falta solo el código de un tipo, ese tipo queda «no disponible en esta base».
2. **Tableros:** muestra los que ya tiene la base (leídos de la base, nunca del portal).
   Se elige el tipo, se pega el enlace de publicación, con vista previa y «Verificar
   enlace» (solo ayuda, nunca bloquea). Un tipo que ya existe en la base cambia solo su enlace.
3. **Usuarios:** activos y con correo (`usuarios.ss_login_web`), con nombre y NIT del
   tercero. Buscador por nombre, NIT o correo. Los marcados reciben **todos** los tableros
   del paso 2. Puede no marcarse ninguno.
4. **Confirmar:** resumen (tableros, orden antes → después, usuarios y códigos) y aviso
   «¿Escribir en la base de datos?». Solo aquí se escribe.

Al terminar, los campos de conexión siguen llenos; «Configurar otro tablero con la misma
conexión» vuelve al paso 2 con la lista releída de la base.

## Qué escribe

- **Lista de tableros** `[{"id":N,"tipo":"…","url":"…"}]`: un tipo existente conserva su
  `id` y cambia solo `url`; un tipo nuevo recibe `max(id)+1`. La lista se **reordena** según
  el orden de *Tipos de tablero BI*; los tipos que no están en el maestro (p. ej. `Shapethy`)
  van al final en su orden original. Las entradas que no se tocan quedan exactamente igual,
  incluso con enlace vacío.
- **Permisos** `INF`, `INF2` y el código de cada tipo agregado, con todas las acciones en
  `'S'`, solo si no existen. El destino es el perfil del usuario si tiene uno
  (`ka_nl_usuario_perfil`), si no el propio usuario. Nunca duplica ni quita.

Orden dentro de la transacción (`SET XACT_ABORT ON`): bloquear `parametros_web`
(`UPDLOCK, HOLDLOCK`) → comparar la huella confirmada (si cambió: 409 y nada escrito) →
revalidar usuarios y códigos → `UPDATE` → `INSERT` de permisos → releer y comparar →
`COMMIT`. Si el `COMMIT` no responde, se relee con una conexión nueva; si no se puede
probar (o el JSON nuevo es igual al anterior) responde 502 `databaseChanged:"unknown"`.

## Tipos de tablero BI (`/configuracion/tipos-tablero-bi`)

Tabla del portal `implementation.bi_dashboard_types` (migración `088`). Semilla, solo si la
tabla está vacía: BI Contable / `Contable` / `INF21`, BI Comercial / `Comercial` / `INF25`,
BI Citas / `Citas` / `INF26`, BI Inventarios / `Inventario` / `INF29`.

- Campos: nombre en el portal, tipo en la lista (letras, dígitos, espacio y `-_.()`, máx. 50),
  código de menú `INF<número>`, orden y activo. Únicos por tipo y por código.
- No se borran: se desactivan (sale del selector). El «tipo en la lista» se bloquea cuando
  ya se usó en un aplicar exitoso. Concurrencia con `rowversion`.
- El orden ordena el selector, ubica los tableros nuevos y reordena los existentes.

## Permisos

| Llave | Para qué |
|---|---|
| `implementation.bi_dashboards.view` | Entrar al asistente, probar conexión, ver usuarios, verificar enlaces |
| `implementation.bi_dashboards.apply` | Escribir en la base |
| `configuration.bi_dashboard_types.view` | Entrar, crear, editar y ordenar tipos |

La migración los asigna a `super_admin`. El backend autoriza siempre; el menú solo oculta.

## Seguridad

- Conexión del módulo del logo (`openGuardedCompanyPool`): TLS con certificado validado,
  solo IP públicas, sin instancias con nombre, 15 s, pool de 1. Si el certificado del
  servidor no es válido para su nombre, se rechaza por diseño.
- Servidor, usuario SQL y contraseña nunca se guardan, registran, auditan ni devuelven. La
  contraseña vive solo en la memoria de la página. Las URL no van a auditoría.
- Enlace (función compartida API/pantalla, el API siempre revalida): `https`, host
  `powerbi.com`, `/view?r=` o `/reportEmbed?` evaluados en la ruta (nunca en `#`), sin
  usuario/contraseña ni puerto, solo caracteres de URL (tampoco `%22 %27 %3C %3E %5C %60`),
  host solo con `a-z0-9.-`; se guarda la forma normalizada.
- Verificación contra Power BI: solo `api.powerbi.com` y `*.analysis.windows.net`, IP
  públicas, sin redirecciones, 5 s.
- Auditoría previa obligatoria antes de aplicar (si falla: 503 y no se abre la base), luego
  final (`auditRecorded:false` si falla). Límite de solicitudes `biDashboards`.
- Tipo en la lista: NFC, solo letras latinas (con tildes y ñ), dígitos, espacio y `-_.()`.
- Hallazgos aceptados sin cambio (revisiones de seguridad v1.2 y v1.3): quien administra tipos define
  los códigos `INF…` (la confirmación los muestra); la cuota de solicitudes es compartida como
  en el logo; durante la transacción hay bloqueo de rango en `usuarios_permisos_web`.

## Riesgos conocidos

- Reordenar cambia el orden en que SAG Web muestra los tableros ya existentes (pedido; se
  muestra antes de aplicar).
- El servicio de Power BI usado para verificar enlaces no está documentado (solo ayuda).
- Dar un tablero a un usuario con perfil lo da a todos los del perfil.

## Pruebas

- API: `api/src/tests/biDashboard*.test.ts`, `biDashboardsHttp.test.ts`. Frontend:
  `frontend/src/tests/TablerosBiPage.test.tsx`, `tablerosBi*.test.ts`. Tabla de enlaces
  compartida: `docs/tableros-bi/url-cases.json`; contrato: `docs/tableros-bi/contract-examples.json`.
- Prueba real en `PruebasAsesoresPYA` con un arnés que usa el código compilado del portal y
  convierte el `COMMIT` en `ROLLBACK` (2026-12-10): conexión cifrada, 10 chequeos en ok,
  8 usuarios, reemplazo de Contable y Comercial, `Shapethy` al final, 4 permisos que se
  habrían insertado para 2 destinos; la huella de la base quedó igual después.

## Despliegue (requiere autorización explícita)

1. Migración `088_bi_dashboard_types.sql` con el ejecutor de migraciones (aditiva,
   re-ejecutable, SQL Server 2019). Respaldo antes en producción.
2. Publicar el API (el push a `main` no lo despliega).
3. Push a `main` para el frontend (rutas y menú). El frontend no publica hoy una cabecera
   CSP, así que la vista previa en `iframe` no necesita cambios; si en el futuro se agrega
   CSP, debe incluir `frame-src https://app.powerbi.com`.

Reversión: retirar el frontend primero y luego el API anterior. La tabla `088` puede quedar:
nada la usa sin el API nuevo. Lo escrito en las bases de las compañías no se revierte desde
el portal.
