# Preparar QA antes de entregar el portal

Propuesta para el candidato seleccionado. Este procedimiento describe las evidencias que debe entregar el responsable autorizado de cada servicio. El verificador solo lee dos archivos locales. Ningún paso autoriza cambios ni conexiones.

## Elegir la prueba

- **consulta** cubre el directorio, la búsqueda y selección del cliente en Nuevo checklist, los permisos, el inventario, la relación de destinos y las integraciones indicadas abajo. No acredita creación, publicación, generación de tareas o entrega de correo externo.
- **propuesta** añade previsualización y guardado de una propuesta con datos sintéticos en QA, sin activación. Requiere autorización de escritura y limpieza. Si se va a probar creación de checklists, activación, temporizadores o envíos reales, preparar un plan adicional antes de declarar listo ese recorrido.
- La base de este piloto mantiene deshabilitados los ocho temporizadores identificados en la revisión. El publicador autorizado debe haber preparado la revisión verificable del catálogo. Para probar actualización automática o entrega por cola, utilizar otra prueba aislada con propietario único, límites, autorización y restauración comprobada. No alterar este informe para que pase.

## Antes del despliegue

1. Desde un árbol limpio de la revisión candidata, registrar los SHA completos de web y API y el hash SHA-256 de cada artefacto inmutable que se va a instalar. Registrar el hash del manifiesto SQL aprobado. Verificar historial, orden y sumas de las migraciones contra la base destino. Si el servidor genera otro paquete o no se puede identificar la versión, resolver la trazabilidad.
2. Acordar y versionar un perfil público de QA. Incluir identificadores opacos de destino web/API/SQL, banderas compiladas y de servicio, política de acceso al origen, versión de publicación admisible, permisos mínimos, aislamiento de objetos, correo y temporizadores. No incluir secretos ni direcciones. Definir orden estable de claves, JSON UTF-8 sin BOM ni espacios, y calcular SHA-256 de esa representación. Reconstruirla con valores efectivos después del despliegue. Nunca calcular el segundo hash copiando el plan.
3. Reservar identificador de ejecución, datos sintéticos, creador autorizado, usuario sin permiso, usuario sin fuentes y una identidad con acceso revocable. Separar usuarios del Portal de los usuarios observados en las bases de clientes. Definir orígenes permitidos, campos mínimos, fecha de corte, combinaciones válidas y totales esperados de acuerdo con la publicación. Si no se autoriza la consulta real, usar datos sintéticos para ensayar y dejar pendiente la prueba de integración real.
4. Verificar degradación compatible entre versiones, paquete anterior, recuperación de configuración y plan de base de datos. Ensayar en un destino desechable cualquier migración o reversión. No asumir que volver al ZIP anterior revierte SQL, permisos, objetos o correos.

## Verificaciones tras desplegar

Cada fila necesita resultado y referencia a un informe sanitizado del mismo despliegue y ejecución. Conservar los originales con acceso restringido. No incluir consultas reales, identificadores de clientes, documentos, cuerpos, destinatarios, rutas de objetos, capturas con datos o enlaces firmados.

| Clave | Evidencia mínima para PASS |
|---|---|
| destinoWebApiQA | El navegador abre el artefacto correcto. La URL resuelta de una petición pertenece al API de QA aprobado. Coinciden versiones, hashes y registros de despliegue de ambos componentes. |
| sqlAisladoTLS150 | El operador verifica SQL operativo de prueba, TLS, versión 2019 y compatibilidad 150, historial y sumas aplicadas. Los permisos efectivos y controles de red impiden escribir en producción. Una etiqueta o prefijo no basta. |
| saludYProteccion | GET /api/portal-runtime-status devuelve 200, backend sql, sqlConnected y sqlSecurityEnabled verdaderos, maintenanceMode falso. Una ruta protegida sin sesión devuelve 401. Verificar cada temporizador por separado en el host y en la aplicación. |
| perfilEfectivo | Coinciden perfil aprobado y observado. Probar ruta y banderas del recorrido. Ausencia de ruta donde se esperaba consulta bloquea la entrega. |
| publicacionAutorizada | Evidencia de publicación ERP y SAG Admin según recorrido, origen permitido, versión de clave compatible, estado verificado y antigüedad dentro del límite acordado. No registrar claves. Probar que una fuente caída se distingue de cero resultados. |
| catalogoYUsuarios | Verificar cantidades y una muestra aprobada de cliente, compañía, dominio, base, licencia y usuarios permitidos contra la referencia autorizada. Verificar también identidad, rol y visibilidad del probador. Si solo hay un reporte por correo, no enviarlo para sustituir una consulta visual. |
| denegadoYRevocacion | El usuario restringido no recibe datos por API directa. Repetir la consulta con permiso retirado en una prueba controlada y caché caliente. Sin fuga entre cuentas, ambientes ni fuentes. |
| checklistDirectoYFicha | Sin preselección aparece Clientes. Probar dos y tres letras, respuesta tardía, error, reintento, selección e invalidación al editar. Desde la ficha, validar cliente y Cambiar. Sin creación real en esta comprobación. |
| relacionYLicencia | Comparar Manual y Por licenciamiento, dos compañías, dominios, base compartida, ambiente equivocado y usuario sin acceso. El origen de cada opción corresponde al catálogo esperado. No activar ni generar tareas. |
| objetoPrivadoYLectura | Con autorización y objeto sintético en QA, cargar, leer, comprobar hash y denegar a otra identidad y a una petición anónima. Confirmar lectura de un objeto histórico de prueba de cada proveedor vigente. Reconciliar limpieza. |
| correoCapturadoSinSalida | Un caso sintético pasa por el renderizador configurado para QA hacia un buzón de captura privado o visor de pruebas, sin transporte a destinatarios reales. Revisar asunto, cuerpo, enlaces a QA y adjuntos, y constatar cero salidas externas. Sin cola pendiente que pueda enviarse después. |
| sinEfectosYReconciliado | Comparar antes y después por ejecución. Cero mensajes externos, trabajos inesperados, escrituras en orígenes o residuos en QA. Revisar errores 5xx y tiempos de espera. Investigar cualquier discrepancia. No borrar datos ajenos o auditoría. |
| recuperacionPreparada | Hay responsable, versión recuperable de cada componente, plan para datos y objetos, prueba del procedimiento y criterios para detener la entrega. |
| previewYPropuestaSinActivar | Solo en propuesta. Verificar vista previa y guardado con autorización, conflicto o revisión obsoleta, doble envío y una sola propuesta válida. Sin activación, tareas ni correo. Reconciliar el estado. |

## Usar los archivos sin tocar el portal

Desde la carpeta qa del curso, con Node instalado, ejecutar primero el ensayo.

~~~powershell
node --test verificar.test.mjs
node verificar.mjs plan.json observacion.json
~~~

El segundo comando **debe bloquear** las plantillas vacías. Para trabajar, hacer copias separadas, guardar el plan aprobado antes del despliegue y mantenerlo fuera del control de quien recolecta observaciones. El verificador admite los siguientes campos.

- target debe ser qa. run tiene el formato QA-20261217-AB12. mode debe coincidir. En propuesta se agrega la clave previewYPropuestaSinActivar dentro de checks de la observación.
- webSha y apiSha usan 40 caracteres hexadecimales en minúscula. Los cuatro Digest usan 64. Pueden diferir entre componentes. Cada uno debe coincidir con su propio valor observado.
- observedAt es UTC con milisegundos, por ejemplo 2026-12-17T16:00:00.000Z. El piloto acepta un máximo de 60 minutos a partir de la evidencia más antigua de la tanda. Invalidar ante cualquier cambio posterior, incluso dentro de esa hora.
- En timers usar la cadena disabled solo con aislamiento comprobado para cada función. Si cambia el inventario, actualizar la política y las pruebas primero.
- Cada campo de checks contiene un objeto como `{"result":"PASS","evidence":"EV-101"}`. Cada ID identifica una evidencia distinta del mismo informe. Usar FAIL o null para faltantes. Nunca inventar referencias.
- maxPickerMs y maxDirectoryMs son presupuestos enteros positivos aprobados en milisegundos. pickerMs y directoryMs contienen al menos 20 tiempos individuales válidos del mismo escenario en caliente. Registrar aparte arranque frío, errores y tiempos de espera. Un error no resuelto impide marcar sinEfectosYReconciliado como PASS. El p95 usa el rango superior de 0,95 × N.

~~~powershell
node verificar.mjs plan.aprobado.json observacion.recolectada.json
$LASTEXITCODE
~~~

Código 0 indica coherencia de los campos, 1 bloquea por evidencia y 2 indica archivos o argumentos inválidos. En automatización ejecutar el comando sin truncar su salida y propagar el código. El verificador no consulta el portal, no comprueba firmas, no verifica el contenido detrás de EV y no descubre funciones nuevas. Para convertirlo en un control obligatorio, conectar recolectores independientes, comparar el inventario real y vincular informes inmutables al identificador de despliegue y al perfil aprobado. Exigir revisión humana de las fuentes antes de entregar QA.

## Traspaso al probador de IA

~~~text
Prueba solamente el recorrido aprobado en QA. Usa la identidad de prueba y el perfil que te entregó el responsable. Antes de interactuar, confirma el destino de la web y el API, la vigencia del informe y el alcance. Detente ante un destino desconocido, datos fuera de alcance o un posible efecto externo. No cambies configuración ni amplíes permisos. No guardes capturas de datos reales, tokens, consultas, correos ni enlaces firmados.

Repite los criterios en una sesión nueva y como usuario restringido. Por cada fallo entrega el ID de ejecución, escenario, paso mínimo reproducible, resultado esperado y observado, estado HTTP, duración, referencia sanitizada y primer punto de divergencia. Distingue fallo de producto, problema de entorno y evidencia insuficiente. Si un paso requiere una escritura no autorizada, márcalo pendiente.
~~~
