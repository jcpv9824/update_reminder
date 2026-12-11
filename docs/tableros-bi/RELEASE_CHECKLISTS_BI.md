# Release acotada de Checklists y Tableros BI

Este ejecutor no instala otros módulos, no toca bases de clientes, no modifica
permisos ajenos y no despliega código. La preparación se hizo sobre `c5b247a`;
los artefactos de API y frontend deben preservar el resto del despliegue activo.

| Versión | Función | Alcance |
| --- | --- | --- |
| 085 | Checklists inicial | Prerrequisito instalado, bajo el mismo SHA-256 |
| 088 | Metadatos de ambiente de Checklists | Exactamente los bytes ya usados en QA |
| 089 | Ambiente opcional de Checklists | Exactamente los bytes ya usados en QA |
| 092 | Maestro de tipos BI de QA | Inmutable, no se ejecuta en producción |
| 093 | Maestro de tipos BI para la release acotada | Permite ensayo con reversión en QA y aplicación explícita en producción |

1. Validar los cuatro archivos (085, 088, 089, 093) en `MANIFEST.sha256` mediante
   `pwsh -NoProfile -File migration/tools/Validate-SqlServer2019Scripts.ps1`.
   La 092 no se distribuye en producción: su hash histórico de QA se utiliza
   únicamente como protección para detectar que no se promueva ese historial.
   Si la 085 falta o una versión existente no coincide con el hash o nombre
   revisados, detenerse; no corregir el historial a mano.
2. Ensayar en SQL Server 2019 aislado (nombre de base `PortalSAGWeb-TEST`,
   compatibilidad 150, 085 exacta). Con sesión efímera autorizada usar
   `-Environment qa -SessionDirectory <sesión-QA> -Rehearse` en
   `migration/tools/Apply-PortalSAGWeb-ChecklistsBiThroughSession.ps1`.
   Sin conexión, `-Environment qa -Rehearse -RenderRehearsalSql` genera un
   lote que conserva la comprobación de base y siempre revierte. Una QA que
   ya tiene 092 puede probar compatibilidad, pero solo una QA sin tabla ni
   historial de BI prueba la instalación inicial y la semilla.
3. Para producción, tomar un respaldo verificable de `PortalSAGWeb`.
   Con la sesión efímera de producción, el ejecutor exige también un full
   reciente antes de escribir. Ejecutar únicamente con autorización:

   ```powershell
   pwsh -NoProfile -File migration/tools/Apply-PortalSAGWeb-ChecklistsBiThroughSession.ps1 -Environment production -SessionDirectory <sesión-producción> -AuthorizeProduction
   ```

   El orden es 088 → 089 → 093 y un fallo revierte los tres pasos. Se verifican
   el ambiente opcional, FK histórica, índice único operativo, cuatro tipos
   iniciales de BI, tres claves de la tabla y las tres autorizaciones de BI a
   `super_admin`. Un segundo lanzamiento con el historial exacto solo
   verifica, sin regenerar tipos de BI que ya se hayan editado.
4. Publicar y verificar el API antes del frontend. Evitar crear o editar
   plantillas de Checklists durante la ventana de despliegue: con el API
   anterior tras el SQL los campos siguen siendo compatibles, pero sus ediciones
   pueden persistir solo en el nivel de versión; con el API nuevo y el frontend
   anterior, las escrituras de plantillas del contrato viejo no se consideran
   disponibles. No habilitar el frontend nuevo hasta verificar el API.
   Para volver atrás,
   restaurar primero el frontend y luego el paquete de API previos. Las
   tablas aditivas no se eliminan como parte de la reversión de aplicaciones.
   Si después del corte se editó la política de ambiente de una plantilla,
   priorizar la recuperación hacia adelante: el API anterior no interpreta
   esa política. Si es indispensable volver al paquete anterior, revisar esa
   diferencia antes de volver a crear checklists con la interfaz anterior.
   Ninguna prueba de liberación llama a `/apply` sobre bases de compañías.

### Comprobaciones para escrituras de BI

- Las pruebas usan destinos sintéticos. Deben demostrar que una versión de
  tipo desactualizada o un fallo del catálogo no produce escrituras en la
  compañía, y que una confirmación SQL incierta no inventa conteos de permisos.
- Volver a probar la conexión si la pantalla de BI quedó abierta antes del
  despliegue: la huella vincula la inspección con el catálogo revisado y el
  destino SQL, sin incorporar credenciales. Al cambiar de compañía, el
  asistente descarta las respuestas de usuarios de una conexión anterior.
  Antes de escribir, el Portal reserva los tipos seleccionados. Tras la
  reserva no se libera el texto del tipo ante un fallo o resultado incierto
  en la compañía; así se conserva la compatibilidad con un tablero que pudo
  quedar escrito. Si SQL no confirma el resultado, revisar el estado antes
  de volver a aplicar.
- El maestro de tipos es administrado por usuarios autorizados. Según la
  decisión B2 de la especificación de BI, esa persona elige los códigos
  `INF…`; el asistente muestra los códigos antes de aplicar. La existencia
  del código en `Menu_Web` no certifica por sí sola que la opción pertenezca
  a BI. Confirme los códigos nuevos contra el menú oficial antes de usarlos.
