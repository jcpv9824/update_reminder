---
name: sag-contrato-catalogo
description: Define y verifica un cambio de Clientes, selector de Checklists o Programar Actualizaciones en Portal SAG cuando intervienen fuentes ERP o SAG Admin, permisos, banderas o latencia.
---

# Contrato del catálogo

1. Identifica revisión y recorrido. Distingue la lista de Clientes, la búsqueda ERP del checklist, las opciones de programación y su activación. Localiza ruta, consulta, permiso, banderas web compiladas y banderas API efectivas en el candidato.
2. Convierte la petición en una tabla de escenario, identidad y permiso, datos sintéticos, acción, respuesta observable y efecto prohibido. Incluye una dependencia lenta, revocación de acceso y resultado vacío. Declara la decisión pendiente que cambiaría la implementación.
3. En checklist separa entrada directa y ficha con cliente, carga de plantillas, búsqueda, selección y validación al crear. Verifica que una respuesta tardía no reemplace la selección actual. En programación conserva compañía, relación cliente-dominio-base, ambiente, licencia y destino físico. Distingue consultar, previsualizar, guardar propuesta y activar.
4. Busca la primera etapa que falla. Para rendimiento mide desde la acción hasta una opción utilizable, separando espera intencional, red, API, SQL, lectura externa y renderizado. Separa arranque frío y caliente. Compara el mismo conjunto autorizado antes y después. Protege la autorización en cada lectura aunque haya caché.
5. Devuelve contrato, contraejemplo, prueba que falla o evidencia faltante y prueba de regresión. Usa solo datos sintéticos en ejemplos. Conserva los límites de ejecución solicitados.
