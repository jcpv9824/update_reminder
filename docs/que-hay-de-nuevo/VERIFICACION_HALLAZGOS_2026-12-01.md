# Verificación de hallazgos de Qué hay de nuevo

- H2: [diagnóstico y propuesta](DIAGNOSTICO_RENDIMIENTO_2026-12-01.md). No incluye ajustes de infraestructura ni una nueva medición en producción.
- H3: la ruta de detalle exige un GUID y ya no puede interceptar la ruta estática de reportes guardados. Pruebas de lista vacía y de errores reales 403/404.
- H4: la vista autorizada viaja en la URL y conserva el contexto al abrir una entrada o ir a reportes y volver con sesión activa. Regresiones para enlaces antiguos y para una URL de asesor sin permisos. No se cambió el flujo de regreso después de un inicio de sesión nuevo.
- H6: la migración 087 agrega «Correr la última versión del menú web». Conserva acciones existentes, incluso cuando ya se configuró una equivalente. El texto de una acción marcada sigue siendo opcional.
- H8 y H9: alineación de casillas, presentación de todas las áreas en la grilla (incluido cerrar durante el guardado) y etiquetas de roles sin cambiar permisos. Verificación de que permisos de tareas, programaciones o checklists no confieren lectura de usuarios.
- H10 y H11: lápiz neutral para corregir, papelera solo para eliminar y una sola tabla con paginación al abrir el detalle. Referencia visual: página 14 del PDF entregado por el usuario.
- H12: vista previa con explicación cuando no hay resultados de prueba y sin opción de guardar un documento vacío. Se conserva la selección de casos con resultado.

H1, H5 y H7 se mantuvieron explícitamente fuera de alcance. No se modificó producción ni se publicó código.

Pruebas focalizadas: 121 en API y 52 en frontend, todas aprobadas. La validación estática de SQL Server 2019 (TSql150) aprobó el script 087, su SHA-256 y los lotes del ejecutor. La comparación visual se hizo con las capturas del PDF; no incluye una prueba visual nueva en un entorno desplegado.

Ambas compilaciones `npm run build` pasaron (frontend con `VITE_WHATS_NEW_ENABLED=true`). El API también pasó `npm run check:no-cosmos-runtime` y el árbol pasó `git diff --check`.

## Ensayo SQL en QA

El runner 087 comprueba con `DB_NAME()` el destino real en cada lote, además de validar la sesión. Se volvió a validar el parser de SQL Server 2019 después de agregar esa defensa. En la sesión efímera de `PortalSAGWeb-TEST`, aplicación y repetición devolvieron PASS; la comprobación SQL encontró un registro exitoso en el historial y una sola acción `correr_menu_web`, activa. No se aplicaron otras migraciones.

La verificación de la bandeja en el QA alojado es un paso distinto. El candidato permanece sin publicar allí y no se verificó el recorrido autenticado.
