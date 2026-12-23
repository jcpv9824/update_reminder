# Catálogo multiempresa: integración local y criterios de activación

Este avance no habilita el catálogo. Es independiente del corte de almacenamiento.

## Dominios, Bases de Datos y Licenciamiento de solo consulta

El modo de inventario observado cruza los clientes de las fuentes ERP autorizadas con una revisión vigente de SAG Admin v2, por país emisor, tipo de documento y coincidencia protegida del documento. Muestra el nombre oficial del ERP, también para clientes inactivos que sí coinciden. No da de alta clientes, dominios, bases ni licencias, no modifica el catálogo operativo y no amplía los permisos de navegación existentes.

- **Dominios:** una fila por cliente y dominio. Si dos clientes comparten host, cada uno conserva su relación.
- **Bases de Datos:** una fila por cliente, dominio y nombre observado de la base, sin colapsar vínculos entre clientes o dominios distintos. Un dominio o una base que aparece en varios ambientes verificados se muestra como tal. No se usa el nombre de la compañía para inferir el nombre de la base.
- **Licenciamiento:** usa la descripción si existe una correspondencia vigente aprobada; si no, muestra el código que reporta SAG Admin. No infiere que el módulo esté instalado en una base concreta ni lo habilita como filtro operativo.

La migración opcional 066 guarda únicamente nombres validados y asociados a registros disponibles del mismo lote de SAG Admin. No guarda host SQL, puerto, usuario, contraseña ni cadena de conexión. No escribe en SAG Admin ni en las bases de clientes. Las revisiones anteriores no se rellenan: Bases de Datos puede aparecer parcial hasta que el refresco habitual publique una revisión nueva. La consulta de estas pantallas solo hace GET; «Actualizar lista» vuelve a leer el Portal y no encola importaciones. No se necesitan perfiles de conteo, destinos físicos aprobados ni cambios en tareas o programaciones.

**Ensayo y activación:** aplicar 066 con `-IncludeCatalog -IncludeCatalogOwnerPublisher -IncludeCatalogObservedInventory` en QA; comprobar que la repetición no duplique cambios. Publicar el API y establecer `PORTAL_CATALOG_SAG_DATABASE_NAMES_ENABLED=true` únicamente con modo SAG `portal-owner`. Verificar una revisión nueva con nombres y respuestas válidas en `/catalog/inventory/{domains,databases,licenses}` con y sin permisos. Activar `PORTAL_CATALOG_OBSERVED_INVENTORY_ENABLED=true` en el API y `VITE_PORTAL_CATALOG_OBSERVED_INVENTORY_ENABLED=true` al compilar el frontend; el modo observado prevalece solo en estas tres pantallas si también está habilitado el catálogo completo. El flujo de Static Web Apps toma la bandera de una variable de GitHub del mismo nombre que el ajuste del API y la mantiene apagada si la variable no existe. Repetir en producción únicamente con autorización y respaldo verificado. Para desactivar, volver a publicar el frontend sin la bandera y después retirar las dos banderas del API. No borrar el historial de revisiones ni la migración aplicada.

## Historial de integración

### Directorio observado V2: criterios de aceptación

- Conservar el identificador opaco del Portal para rutas y vínculos. En Clientes y en los inventarios V2, «ID» muestra el documento original cuando el usuario puede consultar Clientes y la fuente autorizada y su huella sellada lo confirman; nunca muestra el identificador interno ni el token como sustitutos. No reclasificar como «Solo SAG Admin» a un cliente cuya coincidencia ERP quede fuera del alcance del lector.
- Conservar el token histórico exacto. Para la comparación adicional de NIT colombiano, eliminar espacios, cortar desde el primer guion y aceptar solo el número base decimal en el alcance aprobado `CO:NIT`. El documento extranjero se conserva entero para la lógica anterior. Si los dos métodos apuntan a clientes diferentes, o hay más de un cliente candidato, no establecer el vínculo.
- No agrupar ambientes en Dominios/Bases de Datos: mostrar una fila por cliente, relación y ambiente explícito. Filtrar antes de paginar. Licenciamiento ofrece las 24 equivalencias aprobadas únicamente para mostrar nombres: queda excluido el código sin nombre y no se deduce ningún código para BI. No registrar nuevas aprobaciones de módulos operativos.
- Orden de ensayo: comprobar hash/parser de 067, ensayo revertido y repetición en QA; aplicar en QA, desplegar el API compatible, activar la publicación de la variante con la tabla nueva, esperar una revisión fresca y probar las pantallas y alcances. En producción requerir respaldo y autorización SQL vigente antes de tocar el esquema, publicar primero SQL y API, comprobar publicación y recién entonces avanzar el frontend.
- La publicación nueva requiere `PORTAL_CATALOG_SAG_DIRECTORY_ENABLED=true` y el publicador 066 habilitado. La lectura V2 se aísla en `PORTAL_CATALOG_DIRECTORY_V2_ENABLED=true`; el frontend compila el opt-in desde la variable de GitHub `PORTAL_CATALOG_DIRECTORY_V2_ENABLED`. Mantener apagado el catálogo operativo donde ya lo estaba. La reversión de aplicación retorna al lector/publicador anterior, sin eliminar historial ni modificar permisos.

La primera ejecución del paquete de esquema en `PortalSAGWeb-TEST` registró las cinco migraciones 031–035 y pasó la verificación del ejecutor. Una consulta posterior de solo lectura confirmó 0 fuentes activas, 0 revisiones publicadas y 0 nuevas ejecuciones de tareas. No se publicó el API de QA ni se modificó producción.

La migración 036 también quedó aplicada y verificada en `PortalSAGWeb-TEST`. El ensayo `migration/tools/Test-CatalogPhysicalTargetsQa.ps1` usó la consulta real del registro dentro de una transacción revertida: dos vínculos resolvieron un único destino web y SQL respectivamente, volver al valor anterior no reactivó una prueba de ruta/perfil, y quedaron cero filas de prueba. No se abrieron conexiones a bases de clientes ni se activó el programador.

El ejecutor dio `PASS 037` y verificó las migraciones 031–037 en `PortalSAGWeb-TEST`. Una consulta independiente confirmó un registro exitoso de la 037 y cero perfiles de conteo. Es una prueba de esquema, no una certificación de cuentas remotas ni un envío de correo.

Una comprobación de solo lectura en `PortalSAGWeb-TEST` reveló que SQL Server 2019 no emitía hexadecimal válido al convertir directamente `ROWVERSION` a texto. Se convirtió primero a `binary(8)` para conservar un token exacto de 16 dígitos en el reporte, la reconciliación y el lector de programaciones. Las 3 versiones de programaciones activas coincidieron; ninguna de las 3 versiones alteradas coincidió y no se crearon ejecuciones.

La verificación de alcance encontró 3 programaciones activas, 2 por licenciamiento, 2 con asignación individual y 1 grupo de alcance guardado. Seguían sin fuentes del catálogo activas y sin ejecuciones del catálogo. Es evidencia de la forma de los datos de QA, no de generación de punta a punta.

El ejecutor dio `PASS 038` en `PortalSAGWeb-TEST`. `Test-CatalogMatchKeyRegistryQa.ps1` verificó cinco casos: inscripción sin bloqueo, modificación y borrado rechazados, rechazo de una revisión con otra versión y aceptación de la versión y prueba correctas. El ensayo revirtió las transacciones: quedaron cero inscripciones, revisiones y perfiles de prueba.

`Test-CatalogTaskConnectionQa.ps1` ejecutó en `PortalSAGWeb-TEST` la consulta real de autorización: acceso del responsable a la base representativa, denegación a un superadministrador no asignado y a un alias alternativo, cambio al vínculo sobreviviente al ocultar el anterior y bloqueo tras cambiar el perfil. Pasaron los cinco casos y la reversión dejó cero datos sintéticos. El ensayo no consultó Key Vault ni una base externa.

El ejecutor dio `PASS 039` en `PortalSAGWeb-TEST`. Con el registro de tiempo de SQL habilitado, `Test-CatalogTaskConnectionQa.ps1` pasó los siete casos, incluidos prueba vigente antes del corte y prueba registrada tarde rechazada aunque se intentase dar una fecha anterior. `Test-CatalogPhysicalTargetsQa.ps1` confirmó de nuevo la deduplicación y el retiro de certificaciones. Los ensayos no dejaron datos sintéticos.

Las migraciones 040 y 041 pasaron en `PortalSAGWeb-TEST`. El registro sin versión de la 040 se conserva para mantener la historia; el API no lo copia ni lo consulta. `Test-CatalogSagLicenseMapQa.ps1` pasó seis comprobaciones: fecha de aprobación asignada por SQL, aislamiento entre fuentes, exclusión de códigos no observados y módulos inactivos, rechazo a reutilizar una aprobación después de reemplazar el perfil y rechazo a sobrescribirla. Se revirtieron todos los datos sintéticos, sin cargar correspondencias reales.

`Test-CatalogTaskConnectionQa.ps1` volvió a pasar en `PortalSAGWeb-TEST` con 13 comprobaciones y cero filas sintéticas restantes. Ejecutó las consultas SQL de registro, acceso y corte con evidencia sintética de ERP: el acceso requirió un registro exacto activo en una revisión publicada; una revisión sin publicar o un registro ausente o inactivo no autorizaron la consulta. El registro rechazó un ID no canónico y limitó la vigencia a la primera expiración entre el origen y el destino físico. No se abrió ninguna conexión externa.

La versión posterior de ese ensayo pasó 16 comprobaciones: SQL exigió también el enlace operativo aprobado exacto, rechazó el UUID de otro enlace, una revisión válida pero ya reemplazada y el intento de tratar un enlace ERP como local. No quedaron filas sintéticas.

Con el vínculo 042 integrado al acceso y al corte, el ensayo pasó 25 comprobaciones en QA sin dejar filas sintéticas. Una aprobación inexistente o posterior a la fecha de corte no habilita el vínculo. Un retiro posterior no cambia la evidencia que existía al corte, pero sí impide abrir las credenciales en el presente. El vencimiento observado es el primero entre la prueba del destino físico y la revisión vigente del ERP.

El ensayo ampliado, compilando primero el API, pasó 34 comprobaciones en QA. Verificó que el filtro encuentre una tarea por otro alias sin cambiar el representante, rechace combinar cliente y dominio de alias distintos, limite el historial a su entorno y deje de seleccionar una tarea vencida sin reconciliar. Retirar la prueba del representante deja disponible el enlace vigente para consulta, sin autorizar la mutación heredada del original. No quedaron filas sintéticas.

Las migraciones 044 y 045 pasaron en `PortalSAGWeb-TEST` con sus hashes revisados. La 045 preservó la 044 y corrigió la interpretación del guion en la restricción de tokens. `Test-CatalogScheduleOperationApprovalsQa.ps1` ejecutó el lector real y el guard de registro: 19 comprobaciones de versión, ambiente, operación exacta, administrador activo y retiro, sin dejar registros sintéticos. No se precargaron aprobaciones reales.

En `PortalSAGWeb-TEST`, la 042 pasó un ensayo de DDL con reversión y luego el ejecutor registró el checksum revisado. `Test-CatalogOperationalLinksQa.ps1` pasó ocho escenarios, incluidas fechas de registro controladas por SQL, rechazo de registros inicialmente retirados, renovación sobre el mismo UUID, pérdida de evidencia sin reasignación y rechazo de otro cliente opaco. Se revirtieron los datos de prueba. La consulta real del lector compiló y devolvió cero vínculos después del ensayo; no hay todavía datos reales ni consumidores activos.

La 043 pasó una instalación y reejecución idempotente con reversión de DDL, y luego se aplicó en `PortalSAGWeb-TEST` con el checksum revisado. El ensayo de cinco escenarios aceptó dominios compartidos entre clientes y ambientes, conservó IDs históricos, rechazó el duplicado dentro del mismo alcance y no dejó filas sintéticas.

## Flujos integrados

En Conexiones, las acciones de probar y guardar SeaweedFS reciben una instantánea del formulario y de la versión al hacer clic. No dependen de que TanStack Query haya actualizado las opciones de la mutación mediante su efecto posterior al renderizado. Las regresiones conservan deliberadamente la función inicial del observador para comprobar que se envían el destino visible y su ETag, no los valores vacíos iniciales. Las variables de estas mutaciones sólo viven durante la solicitud: se reinicia el observador al finalizar y su caché usa `gcTime: 0`; las llaves no se incorporan a la caché de consultas ni a la documentación. Esta corrección no cambia el proveedor de almacenamiento ni sus permisos.

- **Configuración → Conexiones.** Reutiliza perfiles SQL existentes. El registro distingue los ERP que suministran clientes de SAG Admin. Guardar un vínculo sólo crea un borrador. **Verificar** necesita el permiso de prueba y comprueba TLS, permisos de solo lectura, esquema y una fila como máximo, sin mostrar datos. **Activar** necesita además el permiso de edición, repite la prueba y guarda la certificación sólo si el vínculo y el perfil siguen siendo los mismos. También permite revalidar una fuente activa cuando el perfil cambió; no cambia su rol ni la sustituye. Verificar o activar no publica revisiones ni cambia permisos de la base remota.
- **Clientes.** Vista de sólo lectura, con filtros iniciales «Activos y no verificados» y «En SAG Web». El selector parte de todas las fuentes ERP autorizadas para quien consulta. Las fuentes fallidas se muestran como desactualizadas o no disponibles, no como clientes inactivos ni fuera de SAG Web. La vista anterior se conserva hasta el corte deliberado; no es un fallback ante errores del catálogo nuevo.
- **Acceso.** Los endpoints requieren sesión y permiso de Portal. Además, el backend comprueba el acceso a cada ERP en SQL, no a partir de los filtros enviados por el navegador. La migración 034 no siembra nuevos accesos. El contrato de lectura no devuelve identificaciones en claro, contraseñas, hosts ni cadenas de conexión.
- **Preparación de una revisión.** El servicio de carga sólo admite vínculos activos del entorno indicado. Exige una lectura externa completa en una transacción `SNAPSHOT` y conserva la diferencia entre «sin registros» y «no disponible». Entrega al publicador la versión del vínculo y del perfil, el identificador interno de fila, el estado normalizado y un token HMAC del documento; no entrega el documento original. Antes de abrir la fuente, SQL asigna un número de intento que ordena resultados concurrentes independientemente de su hora de finalización. Las coincidencias de SAG Admin sólo se consideran de un emisor cuando existe un mapeo revisado, y las filas sin emisor no permiten afirmar que otros clientes están fuera de SAG Web.
- **Actualización explícita por fuente.** `POST /api/settings/integrations/catalog-sources/{sourceId}/refresh` recibe únicamente `{}`. Requiere `super_admin` activo y permisos de ver, probar y editar Conexiones; limita las solicitudes y no abre las demás fuentes. SQL verifica de nuevo operador, vínculo y perfil en cada transacción. Solo una revisión sellada reemplaza la actual y la publicación exitosa audita el ID del operador sin valores del origen. La ruta no modifica la pantalla ni programa ejecuciones periódicas. Para SAG Admin, `PORTAL_CATALOG_SAG_ISSUER_MAP` admite pares revisados `countryId`/`issuerScope`; no permite declarar cobertura negativa desde ese mapa.
- **Evidencia de SAG Admin.** La migración 035 permite sellar y conservar el dominio candidato, el ambiente, las letras de licenciamiento aceptadas y las fechas conocidas de inicio por ambiente. El SELECT emite únicamente el hostname y los tres días autorizados; no devuelve la URL completa ni el JSON original. Ausencia o invalidez se conservan como desconocidas. El hostname por sí solo no habilita una conexión ni acredita una base o un despliegue.
- **Selector de Clientes.** El desplegable muestra el nombre de cada base ERP autorizada y permite seleccionar varias o todas. SAG Admin verifica la presencia web y no es una opción del selector. Los filtros iniciales son «Activos y no verificados» y «En SAG Web». La lista inicial requiere presencia confirmada, incluso si el estado en ERP no se ha verificado. Los filtros individuales siguen disponibles. La falta de evidencia no equivale a inactividad o ausencia de SAG Web.
- **Documento visible en Clientes.** El API consulta solo fuentes ya certificadas, activas y autorizadas con el transporte TLS de solo lectura. Antes de emitir un documento comprueba origen, fila y HMAC exacto contra la revisión publicada; la reconciliación normalizada no sustituye el documento que se muestra. No se guarda el documento en SQL ni en almacenamiento de objetos. La caché del proceso retiene temporalmente la lectura por versión de fuente; el navegador recibe respuestas `no-store` y envía las búsquedas del directorio V2 en el cuerpo de POST. Un documento sin confirmación se presenta como «No disponible» sin perder la fila. Para un cliente «Solo SAG Admin» se mantiene la autorización SQL existente.
- **Documento en inventarios V2.** Dominios, Bases de Datos y Licenciamiento (incluido el modal «Ver clientes») muestran el documento original como «ID» únicamente si el usuario también puede consultar Clientes y se verifica el documento de un cliente de la página actual en una fuente autorizada. Si no se puede acreditar, el valor es «No disponible», nunca el identificador interno. Los códigos de licencia no cambian. La búsqueda por documento queda en Clientes y no se envía en la URL.
- **Detalle de Clientes.** Dominio y licenciamiento se consultan en rutas separadas con los permisos existentes de cada opción. El backend resuelve el ID opaco del cliente sólo en fuentes ERP autorizadas y cruza revisiones selladas por emisor, tipo y token exactos. La evidencia incompleta se marca; una revisión vencida no se presenta como actual, y una consulta sin coincidencia no acredita ausencia sin cobertura. Dominios se muestran como texto y agrupados por nombre dentro del mismo cliente, con observaciones separadas por ambiente; no habilitan acceso o programación.
- **Inventario independiente.** Dominios, Bases de Datos y Licenciamiento conservan su URL y permiso de lectura y, con el interruptor del catálogo, usan `GET /catalog/inventory/{domains|databases|licenses}`. La consulta SQL limita por actor, fuente y ambiente antes de combinar o paginar. Para vínculos operativos usa nombres oficiales de revisiones ERP verificadas y relaciones 042; Bases de Datos muestra el alias y el nombre público de su dominio padre sin detalles de acceso. Licenciamiento cruza la identidad exacta y sólo presenta una descripción de módulo cuando tiene correspondencia vigente. Un resultado parcial o no disponible no vuelve al maestro anterior, y ningún error de driver se devuelve al cliente. Las rutas CRUD históricas no se deshabilitan por este cambio de vista.
- **Correspondencia de licencias.** Con la migración 041 un operador puede registrar en `settings.catalog_sag_license_module_approvals` una correspondencia revisada de una letra hacia un módulo existente. SQL exige fuente SAG Admin activa y certificada, versiones exactas del vínculo y del perfil, identificador de aprobación y operador. El detalle muestra el nombre y la descripción de módulos activos solo para los códigos observados. Una letra sin equivalencia queda como «Correspondencia no verificada». No se crean módulos ni se sugieren equivalencias por similitud. Las aprobaciones no se sobrescriben; cualquier cambio de la fuente o del perfil exige volver a aprobarlas. El resolver interno solo prepara IDs de licencia cuando el cliente tiene evidencia vigente, el dominio y ambiente coinciden y no hay observaciones ambiguas. No devuelve los IDs internos al navegador ni habilita por sí solo el generador de tareas.
- **Registro físico.** La migración 036 separa cada relación lógica de un destino SQL o web acreditado. SQL usa una instancia certificada y el GUID leído con la cuenta y TLS aprobados; web usa un identificador de despliegue acreditado, no el texto de la URL. Si cambia la ruta se retira la prueba y volver atrás no la rehabilita. Si cambia el perfil SQL, su versión deja de coincidir. La huella histórica del nombre sólo sirve para rechazar una colisión de GUID con catálogos distintos: no permite unir destinos por nombre. Un cambio de nombre SQL necesita un procedimiento de continuidad antes de volver a aceptar el destino; no se reasigna silenciosamente.
- **Vínculo operativo.** La 042 registra por separado el cliente del catálogo, su correspondencia con el maestro operativo y cada vínculo ERP de un dominio o de una base. Los vínculos tienen UUID estable; las aprobaciones no se sobrescriben y se atan a la versión certificada del origen y del perfil. Un refresco normal que conserva el registro exacto activo y la identidad del cliente no cambia el UUID. Si cambia el perfil, se requiere una aprobación adicional; si se retira el cliente o el vínculo, la historia se conserva. El lector interno conserva vínculos abiertos no verificables y rechaza una lectura de más de 5.000 vínculos en lugar de devolver un conjunto truncado. Una aprobación no certifica el servidor físico, no asigna licencias y no otorga acceso a credenciales.
- **Dominios compartidos.** La 043 permite la misma URL HTTPS normalizada en clientes o ambientes distintos. Cada relación conserva su propio ID y las bases asociadas. Una URL no puede repetirse dentro del mismo cliente y ambiente mientras los registros no estén eliminados. El API devuelve un conflicto controlado para esa colisión. La coincidencia de URL nunca une enlaces automáticamente: al planificar, solo las pruebas del mismo destino físico pueden reducirlos a una sola actualización.
- **Corte de tareas.** La reconciliación local compara la versión de la ejecución y de cada vínculo y guarda estado e historial en una transacción. Antes del corte, un vínculo no comprobado deja de verse; después, la decisión se toma con evidencia vigente a la hora original del corte. Una tarea física sigue visible si conserva un vínculo activo, que es el que se muestra en el tablero. El registro de la ejecución y la generación heredada comparten un bloqueo por tipo y fecha para no generar la misma base o dominio dos veces. La limpieza heredada no cancela ejecuciones del catálogo. La mutación y el acceso a credenciales heredados no utilizan un vínculo de catálogo retirado ni una tarea histórica como autorización. No se eliminan las filas de tareas o programaciones.
- **Barrido de corte.** Se ejecuta en el temporizador diario existente y en el refresco manual autorizado, no en consultas GET ni al guardar una programación. Selecciona hasta 32 ejecuciones abiertas por pasada, prioriza cortes vencidos y usa el reloj de SQL. Lee y aplica la evidencia en la misma transacción. Una consulta a SQL incompleta o fallida no retira tareas; un vínculo comprobado pero sin evidencia válida al corte sí se oculta o retira según la fecha. La 039 separa el instante de verificación del de registro de la prueba. Para un vínculo externo, la revisión disponible debe haberse publicado antes del corte, estar vigente, corresponder al perfil y contener el registro exacto; si el historial de intentos no permite probarlo no se presume que siguiera disponible. La primera revisión después del corte no reabre una ejecución retirada. Falta ensayar el barrido con el catálogo real y verificar la cadencia operativa antes de activarlo.
- **Historia de fuentes al comprobar el corte.** El lector usa la cabecera actual antes del corte y el último evento de la 050 registrado hasta ese instante cuando el corte ya llegó. Considera también fallos y cabeceras retiradas; no busca la última revisión exitosa ni vuelve a la cabecera actual si falta historia. Así, un refresco posterior no retira por error un destino presente al corte, y un éxito posterior no acredita retroactivamente una presencia desconocida. Se mantienen las comprobaciones de configuración, destino, versiones y UUID conocido. El trabajador también omite tareas completadas o canceladas que cambiaron después de leer la cola, antes de pedir evidencia.
  `Test-CatalogTaskCutoffHistoryQa.ps1` pasó **16/16 casos en 370 ms de SQL**, con dos fuentes ERP y dos alias de base sobre un mismo destino físico. Incluye fallos anteriores y posteriores, ausencia de historia, límite exacto del corte, vencimiento, cambios de perfil y supervivencia de un alias cuando el otro pierde evidencia. El fixture histórico de QA usa cuatro de las excepciones de sello INSERT ya revisadas, restauradas antes de las consultas; no suspende inmutabilidad, no consulta fuentes externas y revierte todos sus datos conservando los objetos instalados de la 050. QA independiente aprobó **59 pruebas en siete archivos** de corte, reconciliación, planificación, visibilidad y permisos. La verificación completa del API se repetirá con el candidato conjunto del nuevo ciclo de actualización; no se afirma una carrera real entre sesiones ni un despliegue productivo con estos resultados.
- **Conexión desde Tareas.** Con la lectura del catálogo habilitada, abrir, revelar y copiar requieren una tarea abierta y una asignación vigente. Las personas nombradas prevalecen sobre el rol; poder ver todas las tareas, incluso como superadministrador, no equivale a estar asignado. Se comprueban los permisos existentes de Tareas y el vínculo exacto que representa a la ejecución, sin dar acceso a otras bases que compartan el destino físico. SQL rechaza un vínculo vencido o retirado, evidencia externa vencida y un corte pasado todavía sin reconciliar. Al consultar Key Vault se libera primero la transacción, y se vuelven a comprobar asignación y versiones antes de devolver la contraseña. El registro de auditoría debe persistir antes de la respuesta y contiene identificadores, acción y parte, nunca los valores. Las respuestas no se almacenan en caché; la contraseña se entrega solo en la respuesta de texto a la acción POST explícita. Antes de habilitar el interruptor, publicar también la versión de Tareas que entiende esta respuesta.
- **Generación por día.** El servicio interno `generateCatalogScheduleDay` usa la fecha de negocio de Bogotá como identidad común a la ejecución automática, el refresco y las solicitudes manuales. Un refresco genérico no crea tareas de una frecuencia exclusivamente manual; si se solicita una programación manual concreta, sus destinos se contrastan con todas las programaciones que vencen ese día. La reejecución conserva la identidad y el corte originales. Antes de insertar, SQL bloquea y comprueba la versión de cada programación, el destino físico y todos sus vínculos; una edición concurrente o una operación/asignación incompatible no se transforma en otra tarea. El lector interno obtiene candidatas con alcances y versiones en la misma transacción; no trunca el conjunto como el listado legado. `generateCatalogPersistedScheduleDay` adapta el alcance guardado a los vínculos exactos de la revisión: primero filtra por cliente, dominio, tipo, ambiente y exclusiones, y solo después deduplica. Un conjunto explícito vacío no equivale a todos; un destino fijo ausente queda retenido. Mantiene el conjunto completo de responsables explícitos, distinto por tipo, y no degrada «todas las licencias» si desaparece una requerida. La operación aprobada debe pertenecer a la versión vigente de la programación. El inventario operativo y las entradas HTTP/temporizador ya están conectados en modo catálogo; faltan la alimentación automática con fuentes reales, la evidencia oportuna antes de cada corte y la certificación integral. El cierre de programaciones únicas comprueba el conjunto durable completo descrito más abajo, no sólo la lista heredada.
- **Adaptador de inventario operativo.** `generateCatalogOperationalScheduleDay` convierte la lectura de la 042 en el inventario del programador existente. Exige cobertura, conserva los vínculos no verificables como retenidos y no consulta fuentes después del corte. Para resolver licencias, el servicio necesita una versión de emparejamiento confiable provista por el servidor. El registro de un vínculo ERP vuelve a exigir en SQL que coincidan el UUID, cliente, dominio, base, ambiente, origen, registro y versiones actuales de revisión y perfil. Una reejecución no modifica el historial. La entrada interna aprobada utiliza por defecto la certificación 046; HTTP y el temporizador la alcanzan solo en el modo explícito del catálogo.
- **Cobertura revisada (046).** Un superadministrador activo puede quedar identificado como aprobador de una sola población abierta por ambiente; se conserva el historial y la vigencia no supera 30 días. La aprobación debe provenir de una reconciliación independiente de las fuentes ERP y SAG Admin y de sus vínculos operativos, no de copiar una lista parcial del portal ni de igualar conteos. El resumen es SHA-256 del JSON UTF-8 documentado en `catalogSchedulePopulationDigest`: ambiente, tuplas ordenadas de fuente/rol/versiones de vínculo y perfil, y UUID de vínculos ordenados. No contiene datos de cliente ni credenciales. Una fuente o vínculo nuevo, retirado o sustituido invalida el resumen; una caída temporal puede dejar vínculos existentes no verificables, pero no los elimina ni autoriza sus tareas. No se sembraron aprobaciones ni se abrieron rutas de edición. Falta certificar el conjunto real.
  La migración 046 pasó un ensayo de DDL con reversión y después el ejecutor la verificó en `PortalSAGWeb-TEST`. `Test-CatalogSchedulePopulationCoverageQa.ps1` hizo seis comprobaciones con la consulta real, incluido el vínculo retenido y el retiro o desactivación del aprobador, sin datos sintéticos restantes.
- **Transacción del día certificado.** La entrada interna vuelve a leer la población y las versiones de toda la lista de programaciones, resuelve los destinos físicos y registra los grupos dentro de una sola transacción `SERIALIZABLE`. Obtiene primero los bloqueos compartidos con la ruta heredada, en orden base → dominio. Al terminar vuelve a comparar el reloj SQL con el corte y el vencimiento más temprano de las pruebas usadas por las tareas registradas. Un cambio concurrente o un error en un grupo posterior no deja guardados los anteriores. `Test-CatalogScheduleDayTransactionQa.ps1` verificó el bloqueo y el reloj reales de SQL Server 2019 en tres casos sobre una tabla temporal: éxito, vencimiento y corte. No equivale a una generación completa con datos reales ni a un ensayo de volumen o contención entre sesiones.
- **Intenciones manuales (047).** La solicitud manual queda registrada por ambiente, fecha de Bogotá y versión de la programación; conserva el primer usuario y la hora de SQL en los reintentos. Una edición o un retiro de la aprobación deja la solicitud en el historial, pero evita que el plan la use. La transacción del día vuelve a comparar todas las solicitudes efectivas antes de registrar tareas. El futuro punto de entrada debe comprobar `updates.schedules.generate_tasks` y derivar actor, ambiente y corte del servidor. En `PortalSAGWeb-TEST`, el ejecutor verificó la 047; el ensayo sobre las consultas reales comprobó 10 casos sin datos residuales.
- **Reconciliación manual y automática del mismo destino.** En un día certificado, si la tarea ya cubre los vínculos y programaciones solicitados, se devuelve la referencia existente sin volver a escribirla. Si llega una programación compatible para un vínculo lógico exacto ya activo, SQL vuelve a comprobar el alcance, operación, evidencia física, ERP y licenciamiento aplicable, y añade solo el origen faltante. No cambia representante, responsables, estado, vínculos de conexión ni eventos de registro. Un origen secundario activo para el mismo vínculo puede conservar la visibilidad según las reglas existentes; no crea derechos de conexión nuevos. La prueba de conexión, corte y registro pasó 37 comprobaciones en QA.
- **Alias tardío de un destino ya programado (048).** Un vínculo lógico distinto puede dejar un recibo de procedencia si el destino físico, día, ambiente, operación y responsables coinciden y la prueba vigente de ERP, destino y licenciamiento lo permite. SQL conserva un solo recibo inmutable para la ejecución, el vínculo, la programación y su versión. El recibo no entra en `workflow.task_sources` ni en los vínculos de la tarea: no cambia la lista operativa, las credenciales, el estado, la asignación ni los eventos, y no reactiva un vínculo previamente retirado. Pasaron 21 casos sintéticos en SQL Server 2019 de QA, incluidos el reintento, la ausencia de escrituras de acceso y el rechazo por ambiente, destino, operación, versión o vínculo previo incorrectos.
- **Despacho de generación.** El modo explícito `PORTAL_CATALOG_GENERATION_MODE=catalog` usa el mismo servicio para el temporizador, `POST /api/tasks/generate`, `POST /api/tasks/refresh` y el refresco después de guardar una programación. Requiere ambiente válido, lectura y barrido de corte habilitados y versión de emparejamiento válida. Si falta algún prerrequisito, falla la prueba o vence el corte, no se invoca el generador heredado. Con el modo ausente o `legacy` sigue vigente el comportamiento anterior. No se activó el modo en Azure.
- **Contrato manual del modo catálogo.** Ambos POST conservan `updates.schedules.generate_tasks`. Solo `tasks/generate` acepta `manualScheduleIds`, una lista de hasta 100 identificadores únicos de programaciones manuales activas. El servidor toma su versión actual, guarda la intención exacta y deriva ambiente, actor y corte; el refresco y el temporizador no crean intenciones. Por solicitud HTTP se evalúa una fecha ISO de Bogotá dentro de hoy a siete días. Los contadores distinguen tareas nuevas, existentes, retenidas, conflictos, recibos contables y solicitudes manuales aceptadas. La aceptación de una intención no implica que la tarea se haya generado ni concede acceso a conexiones.
- **Preparación de próximas tareas.** El temporizador y el refresco tras guardar una programación evalúan hoy hasta hoy +7 en Bogotá, en orden, con resultados y transacción independientes por fecha. El corte es la medianoche local al terminar cada fecha. No se generan fechas pasadas ni se llama el motor anterior si una fecha falla. Un resultado parcial conserva los conteos realmente confirmados y se informa como no verificado. En Tareas se mantiene la vista de +4. Un registro futuro del catálogo se puede consultar según los permisos habituales, pero SQL no permite actuar ni abrir, revelar o copiar los datos de conexión hasta su fecha; el contrato heredado no cambia.
  Antes de activar el modo, cerrar el ensayo de concurrencia y tiempo de la ventana completa y la finalización de programaciones únicas documentados en [QA_PROGRAMACION_CATALOGO.md](QA_PROGRAMACION_CATALOGO.md). El cierre local se integra con el modo catálogo, pero no se ha activado en Azure. Que las rutas estén conectadas no significa que el flujo esté habilitado ni certificado con fuentes reales.
- **Prueba previa al cierre de programaciones únicas (049).** El planificador distingue, por programación, una selección fija incompleta de un filtro dinámico que excluye legítimamente vínculos. La transacción certificada reúne los pares exactos vínculo → ejecución para el día, operación y versión vigentes. Retenciones, conflictos, selecciones incompletas o conjuntos vacíos no producen una prueba positiva. Reconocer una tarea existente no basta: se vuelven a comprobar la aprobación, la evidencia de origen, licencias y destino, y sus vínculos operativos exactos. El recibo de la 048 no acredita un vínculo operativo. El procedimiento de la 049 registra cabecera y pares normalizados en la misma transacción del día, con sus dos bloqueos y un reloj SQL; el principal de runtime no escribe directamente en las tablas. Un reintento idéntico adyacente no duplica filas. Un conjunto que pierde o sustituye un par previamente certificado se registra como bloqueado; una nueva observación completa puede recuperarlo sin borrar el historial.
  Se guardan por separado la hora de observación, el corte y el vencimiento de la evidencia recibida. La huella de origen distingue cambios en la versión de conexión, la revisión y el estado y ordinal del intento, aunque la última revisión exitosa siga siendo la misma. La huella no prueba por sí sola la vigencia de toda la población en el corte. El esquema es un prerrequisito del observador en modo catálogo; no hay cambio en modo heredado, ruta pública ni cierre automático. El futuro cierre debe revalidar el conjunto al corte y comprobar la versión, operación, vigencia y el estado de todas las ejecuciones, sin interpretar un intento ausente como éxito. La desactivación y su auditoría deberán confirmarse juntas.
  En SQL Server 2019 de QA, `Test-CatalogOnceObservationsQa.ps1` comprobó 11 casos al aplicar y reaplicar la migración en una transacción revertida. Incluye pares exactos para alias deduplicados, reintentos, reducción del alcance, pérdida de frescura sin cambio de revisión y permisos declarados; no quedaron objetos ni datos del ensayo. La lectura de población volvió a pasar sus 6 casos con la conversión canónica de `rowversion` a hexadecimal. Después, el ejecutor `-Environment qa -IncludeCatalog` aplicó y verificó la 049 desde una copia aislada de `7573357` (SHA-256 `181976c0…`). La comprobación posterior confirmó el historial de la 049 y cero observaciones, vinculaciones activas ERP/SAG Admin, inscripción de clave o aprobación de población en QA. No se cambió producción.
  Las comprobaciones locales de los perfiles ERP y SAG Admin llegaron al control de permisos después de abrir TLS. Las cuentas existentes fueron rechazadas por el control estricto de solo lectura, sin consultar el inventario ni cambiar permisos. No se habilitaron excepciones ni se copiaron secretos a QA.
- **Revalidación del cierre (implementación local, todavía sin activación).** Una observación seleccionada debe ser la última de su fecha, versión y ambiente, positiva y vigente en el corte. La 050 agrega el historial de cabeceras de origen y sus testigos por observación; sólo guarda claves, versiones, estados y fechas, no documentos ni secretos. El último evento registrado hasta el corte debe coincidir con el estado observado: un intento fallido o una cabecera retirada antes del corte impide el cierre, mientras que un refresco normal posterior no borra la prueba anterior. La instalación registra cabeceras existentes a la hora real de instalación y no completa retrospectivamente observaciones antiguas. Se mantienen las comprobaciones de versión actual de configuración y destino.
  SQL reconstruye la población exacta, comprueba todos los pares contra identidad, operación, fechas y destinos de entonces y exige el éxito explícito más reciente de cada tarea. El licenciamiento usa la revisión SAG Admin fijada al corte y correspondencias aprobadas antes de ese instante, con `any`, `all`, ambiente, dominio, exclusiones y padre de base de datos verificados. Un éxito posterior al corte puede contar si la prueba del corte permanece válida y es posterior a cualquier reapertura. La escritura compara la versión, desactiva y audita en la misma transacción. Reabrir una tarea después de cerrar la programación no reactiva esa programación ni genera tareas nuevas, como en el comportamiento anterior.
  El trabajador procesa como máximo 50 candidatos por invocación y usa un cursor por ambiente para que un candidato retenido no monopolice los reintentos. La reserva del cursor termina antes de tomar los bloqueos del día; una interrupción puede retrasar el reintento hasta la siguiente vuelta, no autoriza omitir la prueba. La generación en modo catálogo invoca el barrido una sola vez, también para sus rutas manuales y el refresco por cambio de programación. Los resultados separan cierres, omisiones y fallos; un fallo del barrido no afirma que las tareas ya generadas se hayan revertido ni llama al motor heredado. Las certificaciones completas de comportamiento, concurrencia real y fuentes siguen pendientes.
  La 050 pasó una instalación y reinstalación revertidas en SQL Server 2019 de QA: el ejecutor comprobó 27 tablas y 36 triggers del catálogo, además de los cuatro índices, cuatro claves foráneas, cinco checks y permisos nuevos. Después de revertir quedaron cero objetos nuevos. Esta comprobación de esquema no equivale a un cierre positivo ni cambia producción.
  Después de la revisión independiente, el ejecutor aplicó y verificó la 050 en `PortalSAGWeb-TEST` desde una copia aislada del árbol `921b2086…`. La 050 conserva SHA-256 `755234b6…40f0`; `.gitattributes` fija LF para que el archivo exportado coincida con el manifiesto. El ejecutor confirmó 017–030 y 031–050 aplicadas y verificadas. Una consulta posterior encontró un registro exitoso de la 050, cero eventos de cabecera y testigos, dos cursores iniciales y cero fuentes QA activas. El lector compilado volvió a pasar sus tres casos de ausencia de observación. No se aplicó nada a producción ni se inscribieron fuentes o secretos.
  `Test-CatalogOnceClosureReadQa.ps1` ejecutó el lector compilado en SQL Server 2019 de QA y comprobó tres rutas sin observación, una fecha pasada con bloqueos, una fecha futura con bloqueos y una fecha pasada sin bloqueos. No ejecutó un cierre exitoso ni insertó datos de prueba; los casos positivos y las carreras reales siguen separados.
  La prueba posterior `Test-CatalogOnceCompletionQa.ps1` pasó **29/29 casos en 1.914 ms de SQL**: cierres manuales y por licenciamiento `any`/`all`, dominios y bases, refresco posterior al corte, fallos previos, pares incompletos, exclusiones, perfiles cambiados, cursor que avanza y escrituras de cierre idempotentes. Dos alias de base, bajo dos dominios, comparten un destino físico y una sola tarea completada. El fixture histórico de propietario suspende únicamente siete triggers de fecha durante la preparación sintética y los habilita antes de ejecutar las consultas compiladas; no suspende las reglas de inmutabilidad. Toda la prueba termina con rollback y cero residuos. No usa contraseñas reales ni abre conexiones externas. Esto no es una prueba HTTP, una carrera real de dos sesiones ni una medida de rendimiento con miles de vínculos.
  El primer diseño de la consulta agotaba 90 segundos incluso sin testigos. Se sustituyó la expansión recursiva de CTE por doce etapas tipadas en variables de tabla, conservando los predicados. El lector sigue sin escribir tablas persistentes; su verificador permite únicamente los `INSERT @etapa` de la lista cerrada. El candidato pasó build, guard SQL-only, ambas auditorías y **1.413/1.413 pruebas del API**. La actualización automática de fuentes y la evidencia oportuna al corte siguen siendo trabajo pendiente, no una certificación otorgada por este ensayo.
- **Visibilidad inmediata.** Las consultas operativas de tareas utilizan el vínculo vigente, no solo el último estado persistido por el barrido. Revalidan en SQL el ambiente, el destino físico y la relación ERP aprobada. Si ningún vínculo activo sigue vigente, se oculta la tarea abierta sin modificar su historia; si queda un alias válido, puede representarla. Un filtro puede encontrar la tarea a través de un alias vigente, pero no cambia el representante que se muestra y al que se aplica el acceso a conexión. El historial completado conserva su proyección dentro de su propio ambiente y los accesos de rol y asignación se evalúan por separado. Las mutaciones heredadas vuelven a verificar el representante original en el instante de escribir; no se amplían al alias alternativo. Cuando el corte se cumple sin reconciliar, la tarea queda fuera de la vista operativa hasta el resultado del corte.
- **Operación aprobada.** La 044 registra un ID opaco de operación, el ambiente y la versión exacta de cada programación. La aprobación queda atribuida a un superadministrador activo; no hay regla automática basada en el título de la programación ni permiso de escritura para el principal normal de runtime. `generateApprovedCatalogOperationalScheduleDay` lee ese ID del mismo conjunto versionado que usa para planificar. El registro vuelve a comprobar la aprobación dentro de su transacción; una edición, retiro, cambio de ambiente u operación distinta impiden crear la tarea. Las ejecuciones históricas no se actualizan para adaptar sus IDs a la nueva regla.
- **Licencias para planificar y registrar.** El lector interno usa el cliente opaco, su origen ERP autorizado, la versión de la clave de emparejamiento y el hostname y ambiente exactos. Una evidencia ausente, vencida, ambigua o con códigos sin equivalencia sigue siendo desconocida, no una lista vacía. Dentro de la transacción, cada vínculo de una programación por licencias debe seguir teniendo el mismo conjunto completo de módulos, según las revisiones actuales de ERP y SAG Admin y sus equivalencias aprobadas. SQL aplica los filtros persistidos, incluyendo «alguna» o «todas», y comprueba el vínculo del dominio padre para las bases. Se usa el primer vencimiento entre las pruebas aplicables y el corte de la tarea; si alguna comprobación falla, no queda registrada la tarea ni su evento. Esta comprobación interna no habilita rutas ni temporizadores por sí sola.
  `Test-CatalogExecutionLicenseProofQa.ps1` ejecutó la consulta del repositorio en SQL Server 2019 de QA: 10 escenarios aprobados, cero filas de prueba restantes. Incluye equivalencia exacta, primera expiración, «alguna»/«todas», exclusión, fallo de actualización SAG, hostname con guiones y rechazo de una base al retirar su dominio padre. Es un ensayo sintético; no acredita la cobertura de las fuentes reales ni el flujo completo de generación.
- **Continuidad del vínculo 042.** El acceso vuelve a consultar la aprobación vigente y, para una contraseña, compara también el testigo de la fuente tras leer Key Vault. Después de escribir la auditoría, se vuelve a comprobar la vigencia con el reloj de SQL; si falta evidencia, la transacción revierte y no se devuelve el dato. El testigo se queda en el backend. El corte exige que el vínculo, la correspondencia del cliente y la aprobación existieran a la hora evaluada; una aprobación posterior no se acepta retroactivamente. Si no se puede probar el historial del origen o destino, el vínculo no se da por verificado. Un UUID conocido de la 042 no puede tratarse como un vínculo local ni al registrar una tarea ni al acceder a la conexión o verificar el corte. No se cambiaron roles ni permisos del catálogo.
- **Reporte y conteo de usuarios.** La migración 037 agrega un registro de certificaciones por destino físico, sin claves ni datos de conexión. El contador usa un perfil de solo lectura versionado y verifica por TLS la identidad, los permisos y el contrato de agregado o de `dbo.usuarios`; no reutiliza las credenciales de Tareas. Suma una sola vez cada base física, no personas únicas entre bases. Si no se puede comprobar o consultar una base, muestra «No pudimos obtener los datos de esta base de datos.», distinto de un cero confirmado. Con el interruptor independiente de reporte habilitado, el correo usa nombres ERP publicados y vínculos 042 verificados en fuentes compartidas por el remitente y todos los destinatarios, sin volver al maestro anterior por fallos. Sólo muestra el hostname público de los dominios, no rutas, credenciales ni datos de acceso. Un reporte parcial avisa que puede omitir vínculos; sin fuentes certificadas no se pone en cola. Los permisos de actor, destinatarios y fuentes se vuelven a comprobar antes de entregar la versión encolada. Antes de activar, certificar los contratos de conteo remotos y acotar o renovar la concesión de salida de correo para que la revalidación no supere su vencimiento bajo carga.

**Concesión del correo (implementación local, pendiente de certificación operativa).** El trabajador reclama un mensaje por vez, hasta diez por invocación. Renueva únicamente el propietario e intento exactos que aún no han vencido; adquiere el bloqueo antes de tomar la hora de SQL para que una espera no reactive una concesión caducada. Repite esa verificación después de validar destinatarios y después de obtener secretos/cargar el proveedor, inmediatamente antes de abrir el transporte. Una respuesta de renovación que tarda 30 segundos o más no autoriza enviar. Con 120 segundos de concesión, el transporte tiene un plazo absoluto de 60 segundos: SMTP destruye su socket real (también bajo TLS) y SendGrid cancela su solicitud con un `AbortSignal` por envío, no una carrera de promesas sin cancelación. Se conservan la validación de certificados y las opciones de TLS de Nodemailer; `smtpSecure=false` sigue teniendo el comportamiento STARTTLS oportunista anterior y no constituye una nueva certificación de TLS obligatorio. Los errores de proveedor son mensajes controlados, no datos del driver. La confirmación SQL vuelve a exigir propietario, intento y concesión vigente; un trabajador atrasado no puede finalizar el intento de otro. Falta el ensayo de solapamiento real de dos sesiones y la entrega completa en QA antes de activar. No se promete entrega exactamente una vez: si el proveedor acepta y el proceso muere antes de confirmar en SQL, la recuperación puede repetir el correo; un timeout tampoco demuestra que el proveedor no lo aceptó.

El ensayo `Test-EmailOutboxLeaseQa.ps1` ejecutó la sentencia compilada de renovación en `PortalSAGWeb-TEST` (SQL Server 2019): **7/7 casos**, sin errores SQL y con **0 filas de fixture restantes** tras la reversión. Cubre renovación vigente y rechazo por vencimiento, límite de tiempo, otro propietario, otro intento, estado no procesable e identificador ausente; también comprueba que un rechazo no cambie la versión de fila. La sustitución de propietario es secuencial: este resultado no acredita todavía solapamiento real entre dos sesiones ni entrega al proveedor.

La verificación local del 2026-11-18 terminó con **1.405/1.405 pruebas del API** y **289/289 del frontend**, ambos builds, el guard SQL-only y las dos auditorías de cada paquete aprobados. Se agregó como dependencia directa `@sendgrid/client` exactamente en la versión `8.1.6` ya presente en el lockfile, sin actualizar sus resoluciones. Estos cambios no necesitan DDL nuevo ni modifican App Settings. No se desplegaron, no enviaron correo real y no activaron los interruptores del catálogo. La reversión del código consiste en restaurar el paquete anterior; no requiere borrar historial ni modificar permisos, pero recuperaría también la carrera de concesiones que corrige este candidato.

## Interruptores, desactivados por defecto

### Actualización automática: candidato local 051, no habilitado

La migración `051_catalog_refresh_queue.sql` agrega trabajos por fuente y un
historial inmutable de intentos. El candidato usa concesiones de 120 segundos,
hasta cinco intentos y recuperación con espera creciente. La publicación exige
el trabajo, intento, propietario, concesión, versiones del perfil/vínculo y
prueba de la clave exactos. La revisión, la cabecera, su evento histórico, la
auditoría y la finalización exitosa del trabajo comparten transacción; las
consultas externas no mantienen abierta esa transacción. Un intento superado
por otro no acredita éxito si la cabecera posterior está fallida o no verificada.

Con `PORTAL_CATALOG_AUTOMATION_ENABLED=true` y lectura habilitada, el
temporizador solicita fuentes vencidas cada minuto, con intervalo objetivo de
cinco minutos entre actualizaciones. Procesa como máximo cuatro trabajos por
invocación, en dos tandas de dos. No activa perfiles ni modifica sus permisos.
Cada fuente publica por separado: el fallo de una no revierte otra. Al terminar
reconcilia únicamente el día actual de Bogotá y ejecuta el barrido de corte si
sus interruptores están habilitados. Cerca de medianoche adelanta una pasada
después de la primera tanda; esto no prueba por sí solo todas las carreras de
corte bajo carga ni autoriza ampliar la vigencia de las revisiones.

`POST /api/catalog/refresh` acepta únicamente `sourceIds` opcional (hasta 50
UUID distintos) y encola ERP autorizados, más la dependencia SAG interna cuando
corresponde; devuelve sólo cantidades de ERP. Omitir el filtro significa todos
los autorizados; `[]` significa ninguno. `GET /api/catalog/refresh/status`
consulta el estado sin encolar trabajos y revalida permisos en SQL. Ninguna de
esas rutas devuelve concesiones, perfiles, claves ni datos de conexión.

El frontend necesita además
`VITE_PORTAL_CATALOG_AUTOMATION_ENABLED=true`. Al abrir el inventario o
actualizarlo solicita una lectura nueva; Clientes también lo hace al enviar
una búsqueda o cambiar fuentes. Consulta el estado cada dos segundos, con
límite total de 60 segundos; dejar de observar no cancela el trabajo durable.
Una selección vacía no consulta el catálogo ni solicita actualizaciones. Una
respuesta 401/403 retira datos y caché del alcance afectado. Los interruptores
apagados no generan esas solicitudes.

Evidencia parcial del candidato congelado: 051 y los doce lotes SQL compilados
de cola/publicación pasaron el analizador TSql150 y el SHA-256 de 051 coincidió
con el manifiesto. API pasó **1.440/1.440 pruebas en 159 archivos**, su build,
el guard SQL-only y ambas auditorías. Frontend pasó **302/302 pruebas en 34
archivos**, ambas auditorías, TypeScript y Vite; las pruebas enfocadas fueron
35/35. Los conjuntos completos se ejecutaron uno después del otro. Una
ejecución simultánea anterior de comprobaciones de frontend agotó memoria de
Node; la repetición secuencial final pasó.

El ensayo inicial del guion SQL de QA detectó declaraciones TABLE inválidas en
el propio fixture, antes de ejecutar SQL; se corrigieron y se validó el cuerpo
completo con TSql150. Luego la instalación y reejecución de 051 con reversión
pasó **1/1 en 58 ms**, preservando 050 y sin residuos. El primer ensayo
funcional llegó a 17 comprobaciones y rechazó una fila sintética ERP que
declaraba cobertura de scopes reservada a SAG Admin; se corrigió el dato de
prueba, no la restricción. El ensayo corregido pasó **30/30 en 855 ms**, más
dos comprobaciones de respuestas de estado (dependencia SAG oculta y acceso
revocado), con **cero filas de prueba restantes**. Comprueba publicación,
cabecera histórica y finalización en una misma reversión, pero no acredita la
transacción completa de JavaScript con el escritor de auditoría, concurrencia
real entre dos sesiones ni conexiones externas.

La revisión independiente del frontend repitió 35 pruebas enfocadas y detectó
que enviar de nuevo la misma búsqueda no pedía una actualización. Desarrollo
reprodujo el fallo y corrigió ese caso con una prueba nueva: una búsqueda
idéntica terminada vuelve a encolar y releer; una pendiente se coalesce. El
candidato final pasó TypeScript y Vite. Su suite independiente con
`npx vitest run --maxWorkers=1` terminó **302/303 en 280,07 s**. Sólo falló la
prueba existente de inventario de dominios esperando la tabla durante la carga
inicial de roles; el caso exacto aislado pasó **1/1**, sin cambiar código ni
ampliar tiempos. La prueba nueva pasó. La repetición completa posterior de
Orquestación sobre `6b02c86`, `npx vitest run --maxWorkers=2`, pasó **303/303 en
34 archivos y 93,78 s**, sin editar pruebas, configuración ni tiempos. Se
conserva el fallo anterior como antecedente, no se lo transforma en éxito.
Pendientes: concurrencia y flujo integrado de QA.
No se aplicó 051 permanentemente ni se habilitó automatización en producción
con estos resultados.

| Flujo | API | Frontend (compilación) |
| --- | --- | --- |
| Registro de fuentes | `PORTAL_CATALOG_ADMIN_ENABLED=true` | `VITE_PORTAL_CATALOG_ADMIN_ENABLED=true` |
| Actualización explícita de una fuente | `PORTAL_CATALOG_SOURCE_REFRESH_ENABLED=true`, junto al de administración | — |
| Lectura de clientes | `PORTAL_CATALOG_READ_ENABLED=true` | `VITE_PORTAL_CATALOG_READ_ENABLED=true` |
| Actualización automática del catálogo | `PORTAL_CATALOG_AUTOMATION_ENABLED=true`, requiere lectura y configuración de clave exacta | `VITE_PORTAL_CATALOG_AUTOMATION_ENABLED=true`, requiere lectura |
| Barrido de corte | `PORTAL_CATALOG_CUTOFF_ENABLED=true`, después de la 039 y de certificar el catálogo | — |
| Reporte desde el catálogo | `PORTAL_CATALOG_MASTERS_REPORT_ENABLED=true`, requiere habilitar lectura del catálogo | — |
| Conteo en reporte de maestros | `PORTAL_CATALOG_ACTIVE_USERS_REPORT_ENABLED=true` | — |

La API requiere un entorno explícito `PORTAL_SAG_ENVIRONMENT=qa` o `production`. El lector requiere una versión de la clave de emparejamiento en `PORTAL_CATALOG_MATCH_KEY_VERSION`, coincidente con las revisiones publicadas. Esto no es la clave ni autoriza guardarla en el repositorio.

La actualización explícita lee exclusivamente la versión de Key Vault indicada en `PORTAL_CATALOG_MATCH_KEY_SECRET_VERSION` del secreto `PORTAL_CATALOG_MATCH_KEY_SECRET_NAME`. Debe representar 32 bytes generados con un generador criptográfico y codificados en hexadecimal. La 038 no inscribe valores: un operador autorizado debe registrar una sola vez, antes de cualquier revisión del entorno, la versión numérica, los 16 bytes de la versión exacta de Key Vault y la prueba HMAC producida por `buildCatalogMatchKeyEvidence`; debe usar el bloqueo transaccional exclusivo `portal-sag:catalog-customer-publication:<entorno>`. SQL no guarda la clave, y el publicador exige que coincidan versión, referencia y prueba antes de reservar, registrar un fallo o publicar. No se puede sustituir la inscripción ni tomar la última versión por defecto. Este flujo no rota claves ni inscribe automáticamente. Antes de habilitar, falta hacer la inscripción real y certificar las conexiones. La protección de inmutabilidad no sustituye los controles de acceso al principal de base de datos que tiene privilegios de propietario.

## Auditoría del alcance real: no equivale a un refactor terminado

La revisión de código de `6b02c86` encontró pendientes funcionales, no sólo
pasos de despliegue. Las pruebas anteriores certifican sus casos concretos;
no prueban que todos los datos del origen alimenten ya la aplicación.

| Requisito | Evidencia actual | Trabajo necesario antes de activar |
| --- | --- | --- |
| Clientes ERP en tiempo de lectura | La revisión publica identidad opaca, nombre oficial y `sc_activo`; el consumidor conserva permisos por fuente | Certificar fuentes y resolver su lectura consistente; no inferir país/emisor ni publicar revisiones incompletas |
| Relaciones cliente–dominio–base desde SAG Admin | El contrato sólo proyecta `Customers`: dominio observado, ambiente, fechas y códigos de módulos. No proyecta `Companies` | Incorporar el descubrimiento y la reconciliación automática de relaciones por identificadores estables. Una base nueva del Admin aún no aparece sola en el inventario |
| Inventarios operativos | Los lectores de dominios y bases requieren registros locales y vínculos 042 aprobados | No usar el sembrado manual de unos pocos vínculos como sustituto de la integración completa. Distinguir inventario realmente completo de vínculos conocidos que sí fueron verificados |
| Licencias con nombre y filtros | Se actualizan letras observadas; nombres y filtros usan la correspondencia 041 con módulos locales existentes | Reconciliar el maestro con la fuente autorizada de módulos y completar correspondencias sin inventarlas; no confundir letras desconocidas con ausencia de licencia |
| Programar y previsualizar | `FrecuenciasPage` consulta maestros anteriores; la ejecución del catálogo usa vínculos y pruebas diferentes | Llevar selectores, filtros, validación y vista previa al mismo contrato de catálogo que ejecuta las tareas |
| Cobertura de programación | La aprobación 046 fija fuentes/configuraciones y vínculos conocidos, pero no incluye por sí sola nuevos registros sin vínculo | Detectar relaciones descubiertas nuevas, pendientes o ambiguas; nunca declarar completa una población que omite esos registros |
| Maestros de sólo lectura | Clientes ya lo aplicaba. El incremento posterior bloquea también las 16 mutaciones HTTP de dominios, bases y licencias con lectura del catálogo habilitada | Certificar el corte integrado conservando lecturas históricas, conciliación interna y acciones de tarea autorizadas; no habilitar el catálogo antes de completar su alimentación |
| Conexión de una tarea asignada | Se valida la relación externa, pero se sirve un perfil operativo local con secreto en Key Vault | Completar el aprovisionamiento/resolución para destinos nuevos sin leer contraseñas en el catálogo ni otorgar acceso por semejanza de nombre |
| Conteo de usuarios | Existen contador, certificaciones por destino y mensaje de indisponibilidad | Certificar destinos y cuentas de conteo de sólo lectura y ejecutar el reporte completo; la lectura de origen no demuestra permisos en cada base de cliente |

El archivo de vista suministrado por el propietario relaciona
`Companies.CustomerId → Customers.Id`. La exploración SELECT de metadatos
confirmó esa FK y las columnas `Companies.Id`, `CustomerId`, `IsAvailable`,
`Name` y `StringConnection`. La identidad agrupada del cliente sigue saliendo
de `Customers.Document`, no de `Companies.Document`; no se crea un maestro de
compañías. No se leyó el valor de `StringConnection`: sólo se consultaron
nombres/tipos de columnas. Cualquier proyección nueva debe obtener únicamente
metadatos de destino permitidos, sin devolver la cadena completa ni contraseñas;
un valor no interpretable debe quedar visible como no verificado, no desaparecer
de la población.

La vista original contiene 24 equivalencias explícitas de módulos (A–R y U–Z),
pero no S/T. No se ejecutó su DDL y no se considera ese listado una prueba de
que contiene todos los módulos actuales. Falta comprobar el catálogo completo.

La exploración agregada posterior, usando sólo SELECT con la nueva cuenta,
encontró **86 filas Customers**, ninguna sin documento, y **122 filas Companies**,
sin padres nulos ni desconocidos. Las 122 tenían `IsAvailable=1`; ese dato no
demuestra la semántica de un futuro valor falso ni sustituye `sc_activo` de ERP.
Se observaron **25 códigos distintos: A–S y U–Z**. S aparece en dos Customers y
no está descrito en la vista entregada; T no apareció. Debe conservarse S como
código observado sin inventarle nombre ni excluir a sus clientes de los filtros.
Estos conteos proceden de consultas de exploración separadas, no son una revisión
consistente sellada ni una autorización para afirmar cobertura operativa. No se
consultaron cadenas de conexión ni contraseñas para obtenerlos.

La revisión de consistencia mantiene SNAPSHOT como contrato actual. RCSI da
consistencia por sentencia, no entre las páginas del lector actual. Una
alternativa SERIALIZABLE necesita una decisión explícita y pruebas de bloqueo:
conserva bloqueos hasta terminar la transacción; `LOCK_TIMEOUT` limita la espera
para adquirirlos, no el tiempo que los retiene. No se ha añadido ni activado esa
alternativa. Referencias oficiales:
[niveles de aislamiento](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-transaction-isolation-level-transact-sql?view=sql-server-ver15)
y [LOCK_TIMEOUT](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-lock-timeout-transact-sql).

## Contrato en desarrollo: observaciones de bases desde SAG Admin

El lector dedicado v2 pasó 70 pruebas enfocadas, 62 pruebas en el conjunto
independiente de QA y el build del API. Sobre la
fuente real, la ejecución de solo lectura completó 86 Customers y 122
Companies en 2.051 ms, con cero referencias a padres no encontrados. La prueba
sólo emitió conteos y tiempo. No guardó filas ni publicó una revisión.

El borrador 052 pasó TSql150, incluidos sus tres bloques SQL dinámicos. En
`PortalSAGWeb-TEST`, se aplicó dos veces en una transacción de ensayo, se
verificaron restricciones, triggers y permisos de escritura, y se revirtió.
La lectura posterior dentro del ensayo confirmó 051 presente y los objetos
052 ausentes. El ensayo funcional `Test-CatalogSagCompanyEvidenceQa.ps1`
pasó **34/34 casos en 2.411 ms**, con cero residuos. Incluyó conteos
discordantes, v1 frente a v2 vacío, padres no resueltos, inmutabilidad y
publicación con evento histórico. Fue un ensayo de una sesión con transacciones
revertidas, no una certificación de concurrencia ni del publicador del API.

El lector `sag_admin_v2` debe obtener Customers y Companies en una sola
transacción SNAPSHOT, con conteos y paginación independientes por `Id`. Se
descarta la revisión entera si un conjunto falla, si no coincide su conteo,
o si falla el fin de lectura. Un registro de Companies se conserva aunque
no coincida con un Customer de esa misma revisión o no esté disponible.
`Name` es una etiqueta de origen, no el nombre SQL de la base. El lector de
metadatos no selecciona `StringConnection`, `Token` ni credenciales.

Una exploración adicional de **forma**, ejecutada en SAG Admin con SELECT,
TLS estricto y SNAPSHOT, devolvió únicamente agregados. Las 122 filas tienen
un primer segmento sin `clave=` y ninguna presenta las claves estándar de
servidor examinadas. En 111 casos el primer segmento coincide con el conjunto
conservador de caracteres de dirección evaluado. Esto es coherente con el
formato legado documentado en `dbAccessParser.ts` (servidor primero); no
demuestra un destino aprobado. Una segunda consulta de sólo conteos,
normalizando espacios y mayúsculas en las claves, encontró una clave de
catálogo, una de usuario y una de contraseña en cada una de las 122 filas,
sin claves adicionales ni catálogo duplicado. Los 122 primeros segmentos
incluyen una coma; nueve también incluyen una barra invertida, compatible
con una instancia nombrada. Esto no valida el puerto ni la identidad de
ninguna instancia y no autoriza resolver instancias por SQL Browser.
Una tercera comprobación de forma encontró 102 hosts con sintaxis DNS
conservadora, 113 puertos numéricos en rango y 122 identificadores de base
compatibles. La intersección sin instancia nombrada dio 96 de 122. Es una
estimación sintáctica, no una ejecución del parser final, una conexión ni
una autorización de 96 destinos. Las 26 filas restantes no se descartan ni
se completan mediante deducciones de puerto, servidor o instancia.
La proyección nueva, con reglas explícitas y ya comprobada en SQL Server
2019, dio 98 candidatas y 24 no verificadas en 122 filas (203 ms). Es la
medición del parser final, distinta de la estimación anterior; no constituye
prueba de conectividad, identidad ni autorización.
La proyección para v2 debe contemplar ese formato, ejecutarse en el origen,
y devolver sólo los metadatos permitidos o un marcador no verificado. No se
debe reutilizar el parser legado, que recibe la cadena completa y devuelve
credenciales. No se devolvieron cadenas, credenciales, hosts ni nombres de
bases en estas consultas de forma, ni se contactaron los destinos observados.

En la persistencia propuesta, `expected_sag_company_rows=NULL` significa que
la revisión histórica no tiene esa evidencia; cero significa que el contrato
v2 leyó el conjunto completo y no había registros. Las filas tendrán una
clave primaria `(revision_key, company_record_id)` y conservarán el
`customer_record_id` declarado, incluso si es nulo o no resuelve en esa
revisión. No se crean maestros de compañías en la interfaz. La resolución
será por revisión y cliente, sin unir por nombre ni a través de otra fuente.

El sello verificará conjuntamente los conteos de clientes y asociaciones;
una revisión parcial nunca reemplazará la cabecera. El contrato v1 no se
reclasifica ni se actualiza automáticamente. La evidencia de descubrimiento
no autoriza conexiones ni tareas; el destino físico y su acceso se validan
aparte. Aún no se conecta este contrato a consumidores ni se activa en Azure.

### Límite de autorización del publicador

Una consulta de metadatos en `PortalSAGWeb-TEST` confirmó denegaciones
explícitas para `portal_runtime` en las tablas de identidad, revisión, filas,
scopes, evidencia SAG 035 y 052, cabecera y secuencia de publicación. El
publicador anterior emite DML directamente. Añadir un procedimiento sólo para
Companies no resolvería la escritura del resto ni probaría que el flujo
funciona con una cuenta de privilegio mínimo. La excepción operativa del
propietario no debe convertirse en un requisito nuevo para v2.

El siguiente incremento debe reservar y publicar mediante operaciones SQL
fijas con autoridad acotada, manteniendo los DENY de escritura directa y
sin cambiar las cuentas existentes. Se deben conservar la autorización de
actor o trabajador, la versión del perfil/vínculo, la clave inscrita y el
orden de intentos. El bloqueo de aplicación coordina transacciones: por sí
solo no concede autorización. La prueba de QA debe ejecutar las operaciones
con el principal previsto y comprobar rollback de revisión, cabecera, evento,
auditoría y trabajo juntos, no sólo con la sesión propietaria de migraciones.
Los permisos amplios que ya existen sobre los esquemas `security` y `settings`
impiden tratar un ID de actor enviado por SQL, la pertenencia a un rol de la
aplicación o un verificador SQL legible como prueba independiente de quién
llama al procedimiento. La autorización de aplicación y la identidad SQL
del publicador son controles distintos; los ensayos deben cubrir ambos.

Diseño para 053, todavía no aplicado: un rol SQL exclusivo del trabajador,
sin miembros precargados, puede ejecutar sólo las operaciones fijas de
reserva, publicación y fallo v2. `portal_runtime` y `public` no reciben ese
permiso. La configuración del trabajador deberá usar un principal separado;
si no está disponible, no se usa el pool general ni el propietario como
alternativa. El escritor verifica la concesión, el intento y el ordinal
vigentes antes de publicar. La auditoría identifica al trabajador del sistema;
el usuario que solicitó la actualización permanece como procedencia en la
cola. La publicación correcta tiene que cerrar el trabajo en la misma
transacción. No se modifican credenciales, integrantes de roles ni ajustes
de Azure en este incremento de código.

## Incremento local: cierre de las mutaciones heredadas

`catalogMasterOwnership.ts` centraliza el bloqueo de las mutaciones HTTP de
Dominios, Bases de Datos y Licenciamiento cuando
`PORTAL_CATALOG_READ_ENABLED=true`. Los 16 endpoints conservan autenticación y
permiso de acción antes de responder 409; rechazan incluso a `super_admin`
antes de leer el cuerpo, buscar destinos, escribir, borrar en cascada o acceder
a secretos. Las modificaciones de estado de licencias forman parte de PUT.
No modifica permisos ni DDL, no impide la conciliación interna y no bloquea
consultas/copias/revelaciones autorizadas desde tareas. Con flag apagado o
ausente se mantiene el comportamiento anterior.

La matriz reprodujo primero los **16 fallos** (50 casos ya pasaban). Con el
cambio pasaron **66/66 casos nuevos**, **152/152 pruebas enfocadas** de Desarrollo
y **156/156 en ocho archivos** de QA independiente. El build del API pasó. La
suite completa posterior pasó **1.506/1.506 en 160 archivos, 194,60 s**. Son
resultados locales; no se activó el flag ni se publicó este incremento en
producción. Para revertir el código se restaura el paquete anterior, sin borrar
historia ni cambiar permisos; eso recuperaría también la posibilidad de
mutaciones heredadas al activar lectura del catálogo.

## Antes de activar

1. El esquema 031–054 está aplicado y verificado en QA mediante el ejecutor con `-Environment qa -IncludeCatalog`. La matriz con rollback de 053 (publicador dedicado) pasó 46 casos. Falta comprobar el COMMIT mediante el principal previsto y el flujo de extremo a extremo antes de habilitarlo. Las consultas de tareas requieren la vista de la 042; la carga de dominios compartidos, la 043; y el programador, operaciones versionadas 044–045, cobertura 046, intenciones manuales 047, recibos de procedencia 048, observaciones 049, testigos históricos 050 y cola de actualización 051. Activar filtros y programación solo cuando las correspondencias estén certificadas.
2. Integrar y certificar la carga de revisiones con cuentas de sólo lectura, credenciales referenciadas y pruebas de aislamiento por fuente. Un borrador no cuenta como fuente habilitada y un endpoint que responde no equivale a un catálogo alimentado. El ciclo automático del candidato 051 todavía necesita certificación integrada y operativa: la publicación conserva por defecto 30 minutos de frescura y el temporizador diario heredado sólo corre a la 01:00 de Bogotá. Debe demostrarse que la cola y la reconciliación periódica producen una lectura y observación oportunas antes de cada corte, con aislamiento de fallos, límites de trabajo y autorización de publicación; no se resuelve ampliando artificialmente la frescura ni declarando suficiente el fixture histórico de QA.
3. Conectar y certificar las relaciones cliente–dominio–base, el catálogo de licencias, la deduplicación en la programación y en tareas, y el reporte de usuarios activos. El código de comparación, corte y conteo no habilita por sí solo el programador, no identifica destinos físicos sin evidencia aprobada y no prueba el esquema `usuarios` de una base remota. Verificar de punta a punta en QA la asignación, el corte y los registros de apertura, revelación y copia usando un perfil de prueba, no credenciales reales de clientes.
   La revisión ERP y el registro físico aún no identifican por sí solos el mismo vínculo lógico. Poblar y certificar la correspondencia aprobada de la 042 antes de habilitar consumidores; nunca inferirla por nombre de cliente, hostname, nombre de base o coincidencia casual de identificadores. Los listados heredados sin paginación tienen un tope: no constituyen un inventario completo. El proveedor futuro deberá comprobar las versiones de las revisiones y de las equivalencias utilizadas en cada planificación, y volver a comprobar el vínculo al registrar o autorizar la tarea. Con vínculos ya registrados, no ejecutar el reemplazo masivo heredado de la 021: elimina filas de maestros referenciadas por estas claves foráneas. La carga del catálogo debe reconciliar sin borrar identidades ni historia.
   No reinstalar el índice global antiguo si ya existen nombres compartidos. El rollback del API no borra relaciones ni cambia el índice; un eventual rollback del esquema requiere conciliar las colisiones globales con el responsable y preparar una recuperación separada.
4. Certificar en QA el corte de clientes una vez migrados sus consumidores. Al activar la lectura del catálogo, el servidor rechaza creación, edición, borrado, desactivación y reactivación por el API heredado, incluso para administradores; las lecturas heredadas se mantienen para los módulos que aún dependen de ellas. Verificar permisos, historial, tareas, reportes y reversión antes de habilitar los interruptores en producción.

## Preflight de un perfil inicial

### Perfiles iniciales registrados por autorización del propietario (2026-11-18)

Se leyeron los dos archivos locales `.env` entregados por el propietario, sin
imprimir sus valores. En la sesión autenticada de `super_admin` del Portal de
producción se crearon **SAG Admin · Catálogo** y **ERP · Clientes (fuente
inicial)** usando el flujo existente **Guardar y validar** de Conexiones. Ambos
mostraron validación de TLS y consulta de lectura exitosa. Las contraseñas se
guardaron mediante el servicio existente en Key Vault, nunca en SQL ni Git.
Los dos perfiles quedaron **deshabilitados**: guardar un perfil no certifica ni
activa su vínculo de catálogo. No se cambiaron App Settings ni permisos remotos.

El preflight inicial encontró SNAPSHOT deshabilitado en ambas fuentes; no
se sustituyó por RCSI ni se cambió la configuración de los orígenes desde el
Portal. Después de que el propietario habilitó SNAPSHOT, la comprobación
directa de los dos perfiles de sólo lectura devolvió `verified`: ambos
orígenes pasaron esquema, permisos efectivos y lectura bajo SNAPSHOT con TLS
estricto. No se devolvieron credenciales ni filas. Este resultado certifica la
conexión y el contrato de lectura del origen, no una publicación en el Portal:
los perfiles siguen sin una activación de catálogo certificada.

**Verificación posterior a habilitar SNAPSHOT.** Una lectura de `sys.databases`
confirmó `snapshot_isolation_state=1` (`ON`) en ERP y SAG Admin. El verificador
normal aprobó SAG Admin; ERP no pasó con los plazos vigentes. Una ejecución
diagnóstica del lector existente con 15 s por sentencia, 30 s totales y tope de
5.000 filas completó **3.516 filas ERP** en 13,27 s y **86 filas SAG Admin** en
1,47 s. Sólo se emitieron conteos y tiempos. En ERP el control de esquema y
permisos tomó 10,63 s; cada página tomó menos de 200 ms. El plazo normal por
sentencia es 4 s. La evidencia apunta al plazo del control previo, no al inicio
de sesión ni a SNAPSHOT. Falta corregir y certificar ese límite sin debilitar los
controles de solo lectura ni ampliar el plazo de las páginas. No se publicaron
revisiones, activaron fuentes ni cambiaron configuraciones durante la prueba.

El candidato posterior separa los plazos: 15 s para esquema/permisos, 4 s
por página por defecto, 20 s para la lectura completa y 30 s para el
verificador. No cambia el SQL ni los controles de permisos, TLS y SNAPSHOT.
Con el API compilado y sin overrides, el verificador aprobó ERP (12,53 s)
y SAG Admin (1,40 s). Las lecturas completas dieron ERP 3.516 filas (13,18 s)
y SAG Admin 86 filas (1,37 s). La prueba usó las cuentas de solo lectura y
sólo emitió conteos y tiempos; no publicó revisiones ni activó fuentes.

Los antecedentes siguientes corresponden a perfiles anteriores y no describen
los permisos de las nuevas cuentas de sólo lectura.

Después de compilar el API, ejecutar desde `api/`: `node scripts/verify-catalog-origin.cjs <archivo-env-fuera-del-repo> <erp_v1|sag_admin_v1|sag_admin_v2>`. Para un vínculo SAG Admin nuevo, usar `sag_admin_v2`: valida en una sola lectura SNAPSHOT tanto el inventario como la proyección de destinos, sin leer contraseñas de compañías ni requerir el publicador. El comando sólo devuelve el contrato y el estado; no copia el archivo, no publica datos ni modifica la configuración. El servidor debe ser un hostname con puerto numérico opcional (`servidor,puerto` o variable separada). Las credenciales nunca se pasan por argumentos.

Si el perfil local especifica una instancia, el puerto debe ser explícito: `servidor\INSTANCIA,puerto` o `servidor,puerto\INSTANCIA` para el formato local anterior. El transporte solo conecta al hostname y puerto dados, sin SQL Browser ni redirecciones. Después de validar TLS comprueba la instancia en la misma transacción de solo lectura antes de consultar el esquema o la proyección. Un puerto contradictorio, un cambio de destino o una instancia inesperada termina el preflight sin leer datos de clientes.

En una prueba previa del ERP, el puerto respondió, la conexión TLS se completó y se inició la transacción `SNAPSHOT`, pero el nombre devuelto por `SERVERPROPERTY('InstanceName')` no coincidió con la instancia indicada. La nueva comprobación local devolvió `unavailable / connection_failed`: no acredita que la identidad o la conectividad estén corregidas. Validar el puerto y la identidad esperada con el administrador del origen; no desactivar la comprobación ni cambiar permisos por este resultado.

El perfil local de SAG Admin usa el Administrador de credenciales de Windows, no una contraseña en el archivo ENV. Por eso el verificador Node que exige `SOURCE_SQL_PASSWORD` no puede certificar ese archivo directamente. Con la herramienta de lectura existente, la conexión validó TLS, pero el preflight comprobó `DbOwner=1` y permisos amplios; `InventoryRan=false`. No se cambiaron permisos ni se leyó el inventario. La intención de usar una cuenta de sólo lectura no sustituye verificar los privilegios efectivos de la cuenta finalmente configurada. Estas comprobaciones no modifican ni activan perfiles de Azure.

El inventario actual de Azure no tiene un API o frontend dedicado de QA. El workflow principal apunta al API de producción, así que no se usa como prueba de QA. La base `PortalSAGWeb-TEST` sí está disponible; al revisar, no tenía perfiles SQL guardados para certificar.

Una consulta de solo lectura encontró 20 módulos activos en el maestro de licencias de QA, ninguno con un código de una letra compatible con el formato observado en SAG Admin. El detalle conserva los códigos observados; para asignarles nombres y usarlos como filtros de actualización hace falta una correspondencia verificada, no una unión por coincidencia aproximada de nombre.

La consulta de sólo lectura posterior a 057 confirmó 25 códigos observados
en SAG Admin v2 (A–Z, excepto T), cero mapeos y cero aprobaciones en QA.
La cuenta del origen no ve tablas ni vistas con nombre de licencias o
módulos en la inspección de metadatos. Esto no demuestra que el diccionario
no exista: el dueño del catálogo debe facilitar una fuente autorizada o
confirmar la correspondencia antes de activar los filtros.

## Política de consulta en Kind Rock QA

La consulta del directorio e inventario observado y los selectores ERP del
portal conservan la última publicación exitosa sin caducidad temporal solo
si el ambiente lógico es QA y la conexión apunta a `PortalSAGWeb-TEST`. No
se cambian fechas de publicación ni revisiones selladas. Se mantiene la
fecha real de observación. Continúan aplicando el estado de la fuente, el
último intento, el vínculo, la configuración activa y el alcance del usuario.
Un intento fallido o el cambio de perfil no se considera verificado.
Producción, ejecución de tareas, autorizaciones operativas y sus pruebas de
vigencia conservan los controles de vencimiento existentes.

## Continuidad de la consulta en producción

El 23 de diciembre de 2026, la última observación ERP al diagnosticar el incidente fue a las 12:45 de Bogotá. Su vigencia terminó a las 13:15. Se registraron seis trabajos fallidos de cinco intentos mientras SAG Admin seguía publicando. La reserva seguía funcionando. Los eventos de cola no identifican por sí solos si el problema está en la red, la validación del esquema, una página o la publicación.

La consulta visual V2 de Clientes, Dominios, Bases de Datos y Licenciamiento admite el último ERP sellado hasta 24 horas **desde la observación**, si el entorno es producción, la base es PortalSAGWeb y siguen coincidiendo cabezal exitoso, intento, perfil, vínculo, clave, estado de la conexión y acceso del usuario. El límite de 24 horas es una propuesta de continuidad que debe revisarse antes de publicar. Se indica cobertura parcial y en Clientes se muestra la fecha de la fuente y estado desactualizado. No se reconstruye un cliente por nombre. Un SAG Admin vencido, cambio de identidad, revocación o revisión incompatible sigue bloqueando la relación. No se modifica la vigencia de programación, tareas, credenciales, Novedades ni Checklists en producción.

El lector de fondo del ERP recibe 70 segundos y el proceso de lectura un límite exterior de 80 frente a 120 de la reserva. Las páginas, la validación del esquema y los consumidores interactivos conservan límites propios. Confirmar que la lectura y la publicación caben en la reserva bajo carga antes de aprobar la entrega. Una lista incompleta y vacía puede reconsultarse a los 45 y 90 segundos sucesivos sin iniciar importaciones. No se reintenta automáticamente una denegación.

### Comprobar cada actualización

1. Verificar destino, versión web, API y migraciones. El flujo GitHub compila una vez con el perfil de lectura explícito, comprueba su destino y entrega ese artefacto. Cada vista previa apunta a QA. Este flujo no instala Azure Functions. Confirmar las políticas de origen y autenticación de cada vista previa antes de usarla.
2. Confirmar en cada API las opciones de lectura de clientes, inventario observado y directorio V2, versión de clave, fuentes activas, acceso y publicación reciente de ERP y SAG Admin. Validar por separado los ocho temporizadores contra la política del entorno. El protocolo de QA aislada de scripts/qa-catalogo no representa el perfil actual de QA compartida con actualización automática.
3. Revisar los metadatos del cabezal, trabajos e intentos con permisos de lectura. Alertar al responsable tras dos reintentos consecutivos o al alcanzar 20 minutos sin publicación correcta. Mostrar cobertura parcial no resuelve el fallo. Correlacionar tiempos de conexión, esquema, páginas, sellado y confirmación SQL sin contenidos ni identificadores de clientes.
4. En un entorno desechable probar las cuatro vistas con un usuario autorizado y otro restringido. Simular ERP vigente, vencimiento de 31 minutos con SAG vigente, recuperación sin recargar sesión, límite de 24 horas, fuente revocada, cambio de vínculo, falla del último intento y falta de SAG. Exigir ausencia de datos ajenos y de efectos secundarios. Verificar que los selectores operativos rechacen una revisión vencida.
5. Antes de cualquier despliegue, acordar la versión anterior recuperable de ambos componentes, contrastar resultados con el volumen autorizado y resolver el método de publicación de la API. No activar tareas o correos como parte de esta comprobación.
