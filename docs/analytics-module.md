# Módulo de analíticas — CRM, vendedores, Sofía y propiedades

**Estado:** MVP de Resumen y Consultas implementado; fases C–E pendientes

**Última revisión:** 2026-08-29

## Estado de implementación

Implementado en la primera entrega:

- módulo backend `analytics` con `routes.ts → service.ts → repo.ts`;
- `GET /v1/analytics/overview` y `GET /v1/analytics/leads`;
- período por defecto de 30 días y filtros comunes ejecutados en backend;
- cohortes, toma, mediana/P90, distribuciones y volumen diario;
- indicadores actuales de conversaciones, handoffs e inventario disponible;
- acceso inicial exclusivo para administradores;
- aislamiento RLS y pruebas de integración con dos tenants;
- pantalla `Analíticas` con pestañas Resumen y Consultas, filtros por URL,
  estados vacíos y loaders.

No se agregó una migración: esta entrega utiliza únicamente datos existentes.
Quedan pendientes la fase C (vendedores, Sofía y propiedades completas), las
comparaciones contra el período anterior y toda la instrumentación histórica
de las fases D y E.

## 1. Objetivo

Construir un módulo tenant-aware que permita entender:

- cuántas consultas llegan y por qué canal;
- cómo se asignan, toman y convierten los leads;
- cómo responde cada vendedor;
- cuánto trabajo resuelve o deriva Sofía;
- qué propiedades generan demanda y cómo evoluciona el inventario;
- dónde existen demoras, errores o costos evitables.

Este módulo es comercial y operativo para cada inmobiliaria. No reemplaza el
futuro `GET /admin/metrics`, cuyo objetivo es medir la plataforma SaaS completa
(tenants, usuarios y volumen global) para el `super_admin`.

## 2. Conceptos y reglas

- **Consulta y lead:** hoy son el mismo registro de `leads`.
- **Asignado:** existe un responsable en `assigned_to`.
- **Tomado:** una persona asumió la atención y existe `tomado_at`.
- **Conversación de Sofía:** registro de `conversations` con sus mensajes.
- **Derivación:** `handoff` creado cuando Sofía decide pasar a una persona.
- **Conversión:** lead cuyo estado actual o histórico es `ganada`.
- **Período:** por defecto últimos 30 días, usando la zona horaria del tenant.

Las métricas deben indicar si miden:

1. eventos ocurridos dentro del período; o
2. una cohorte de leads creados dentro del período observada en su estado actual.

No se deben mezclar ambas interpretaciones en el mismo indicador.

## 3. Datos disponibles actualmente

### 3.1 Leads

Ya existen canal, propiedad, vendedor asignado, estado, clasificación,
`created_at`, `updated_at`, `tomado_at`, `tomado_por` y `tomado_origen`.

Permiten calcular:

- altas por período y canal;
- estado y clasificación actuales;
- asignados, libres, tomados y pendientes;
- tiempo creación → toma;
- responsable actual y persona que tomó;
- conversión actual de cohortes;
- consultas vinculadas a propiedades.

No permiten saber la fecha exacta de cada cambio de estado o reasignación.

### 3.2 Vendedores y handoffs

`vendedores_agente` registra disponibilidad, última asignación y contador
acumulado. `handoffs` registra vendedor, motivo, asignación, toma y resultado.

Permiten calcular:

- distribución actual del round-robin;
- handoffs asignados, tomados y vencidos;
- tiempo asignación → toma;
- carga pendiente por vendedor;
- reasignaciones por timeout.

### 3.3 Sofía y conversaciones

`conversations` registra canal, estado, vendedor, intención, tipo de propiedad,
zonas, presupuesto, temperatura, resumen y fechas. `conversation_messages`
registra rol, tipo, contenido, metadata y fecha.

Permiten calcular:

- conversaciones creadas por período y canal;
- conversaciones en bot, esperando humano, humano o cerradas;
- tasa de handoff;
- mensajes del lead y de Sofía;
- mensajes por conversación;
- tiempo conversación → handoff;
- intenciones, temperaturas, zonas y presupuestos;
- uso de audio, imagen o documento.

No existe todavía un resultado explícito que indique que Sofía resolvió la
consulta. Tampoco se registran de forma normalizada tokens, costo, latencia ni
versión del prompt/modelo por ejecución.

### 3.4 Propiedades

Ya existen creador, operación, tipo, precio, estado, ubicación y fechas.

Permiten calcular:

- inventario actual por estado, operación, tipo, zona y vendedor;
- propiedades creadas en el período;
- consultas y leads por propiedad;
- propiedades con cero consultas;
- relación entre inventario y demanda.

No existe historial de estados, vistas del sitio, fecha de publicación ni fecha
real de venta/alquiler. `updated_at` no debe usarse como sustituto.

### 3.5 Operación de Zernio

`channel_webhook_events` permite medir eventos recibidos, procesados, errores,
intentos y demora de procesamiento. Como no tiene `tenant_id` persistido, para
analíticas por tenant hace falta resolver la cuenta desde el payload o agregar
esa relación en una fase posterior.

## 4. Versión simplificada con datos actuales

Esta versión no requiere una migración estructural. Agrega consultas agregadas,
endpoints y una pantalla de analíticas.

### 4.1 Filtros globales

- período: hoy, 7 días, 30 días, mes actual, rango personalizado;
- canal;
- vendedor;
- operación;
- tipo de propiedad;
- zona;
- clasificación.

Los filtros deben viajar al backend. El panel no debe descargar registros para
agruparlos en el navegador.

### 4.2 Resumen

Indicadores principales:

- leads creados;
- leads tomados y porcentaje de toma;
- tiempo mediano hasta la toma;
- leads nuevos, en contacto, ganados y perdidos;
- conversión actual de la cohorte;
- conversaciones de Sofía;
- porcentaje derivado;
- propiedades activas;
- propiedades sin consultas.

Gráficos y tablas:

- consultas por día y canal;
- embudo por estado actual;
- clasificación potencial/fantasma/sin clasificar;
- demanda por operación, tipo y zona;
- variación contra el período anterior equivalente.

### 4.3 Consultas y leads

- volumen por canal y día;
- con propiedad vs. consulta general;
- asignados vs. libres;
- tomados vs. sin tomar;
- toma desde panel vs. WhatsApp Business;
- tiempo mediano y percentil 90 de toma;
- estado y clasificación actuales;
- leads por propiedad;
- leads sin propiedad;
- pendientes por antigüedad: `<1 h`, `1–4 h`, `4–24 h`, `>24 h`.

La conversión inicial se calcula como leads creados en el período cuyo estado
actual es `ganada`. Debe rotularse como métrica de cohorte, no como “ganados en
el período”.

### 4.4 Vendedores

Tabla por vendedor:

- leads asignados actualmente;
- leads creados en el período que quedaron asignados;
- leads tomados por la persona;
- pendientes sin tomar;
- tiempo mediano creación → toma;
- handoffs recibidos, tomados y vencidos;
- porcentaje de handoffs tomados;
- leads ganados/perdidos de su cohorte;
- conversión actual;
- distribución relativa del round-robin.

El contador acumulado de `vendedores_agente` sirve como control operativo, pero
los rankings del período deben salir de `leads` y `handoffs` filtrados por fecha.

### 4.5 Sofía

- conversaciones creadas;
- conversaciones todavía en bot;
- derivadas a humano;
- tasa de derivación;
- tiempo mediano hasta derivación;
- cantidad de mensajes entrantes y salientes;
- mensajes promedio por conversación;
- intención, temperatura, tipo, zona y rango de presupuesto;
- motivos de handoff;
- conversaciones con resumen y sin resumen;
- conversaciones sin actividad reciente.

En esta versión no debe mostrarse “resueltas por Sofía”, porque no existe una
señal confiable. Puede mostrarse “sin derivación”, aclarando que incluye chats
activos, abandonados y posiblemente resueltos.

### 4.6 Propiedades

- inventario actual por estado;
- altas durante el período;
- distribución por operación, tipo, zona y vendedor;
- cantidad de consultas por propiedad;
- propiedades más consultadas;
- propiedades activas sin consultas;
- promedio y mediana de consultas por propiedad;
- demanda por tipo/zona comparada con inventario disponible.

No se incluye tiempo en mercado ni ventas por período hasta tener historial de
estados.

## 5. Contrato API propuesto para el MVP

Crear un módulo `analytics` en `back-lamelas` con capas
`routes.ts → service.ts → repo.ts`:

```text
GET /v1/analytics/overview
GET /v1/analytics/leads
GET /v1/analytics/sellers
GET /v1/analytics/sofia
GET /v1/analytics/properties
```

Parámetros comunes:

```text
from, to, timezone, canal, seller_id, operacion, tipo, zona, clasificacion
```

Reglas:

- Zod valida fechas, rango máximo y enums;
- todas las consultas corren con tenant-context y RLS;
- admin ve el tenant completo;
- vendedor solo ve métricas derivadas de leads, propiedades y handoffs que le
  corresponden;
- `super_admin` usa otro endpoint para métricas globales de plataforma;
- respuestas incluyen `from`, `to`, `timezone` y definición de cohorte;
- agregaciones pesadas viven en repositorios, con SQL parametrizado cuando
  Prisma `groupBy` no alcance;
- revisar planes con `EXPLAIN ANALYZE` antes de agregar índices.

No conviene extender indefinidamente `/v1/leads/stats`: ese endpoint puede
mantenerse como resumen compatible y delegar internamente al nuevo módulo.

## 6. Pantalla propuesta

Agregar `Analíticas` al panel, inicialmente solo para administradores, con tabs:

1. Resumen.
2. Consultas.
3. Vendedores.
4. Sofía.
5. Propiedades.

La interfaz debe priorizar comparación y lectura operativa:

- selector de período persistente;
- filtros en una barra única;
- indicadores compactos con variación;
- líneas o barras para series temporales;
- embudos solo cuando representen etapas reales;
- tablas ordenables para vendedores y propiedades;
- estados vacíos y aclaraciones de definición;
- descarga CSV diferida hasta validar las métricas.

## 7. Versión completa: instrumentación adicional

### 7.1 Historial de leads

Agregar una tabla de eventos inmutable para registrar:

- creación;
- asignación y reasignación;
- toma;
- cambio de estado;
- cambio de clasificación;
- cierre y reapertura.

Cada evento debe guardar tenant, lead, tipo, actor humano/sistema, valores
anterior/nuevo, origen y fecha. La mutación y el evento se escriben en la misma
transacción.

Esto habilita ganados por período, tiempo por etapa, tiempo hasta cierre,
reasignaciones y embudos históricos verdaderos.

### 7.2 Historial de propiedades

Registrar publicación y cambios de estado con fecha, actor y valores. Evaluar
campos explícitos `published_at`, `closed_at` y motivo de cierre.

Habilita:

- tiempo en mercado;
- reservas, ventas y alquileres por período;
- tasa de salida del inventario;
- propiedades reactivadas;
- rendimiento por vendedor sin depender del estado actual.

Las vistas del sitio requieren eventos propios en `lamelas-web`; no se pueden
inferir desde la base actual.

### 7.3 Resultado de conversaciones

Registrar cierre y resultado explícito:

- resuelta por Sofía;
- derivada y tomada;
- abandonada por el contacto;
- cerrada por humano;
- error técnico;
- spam/prueba.

Agregar `closed_at`, `outcome`, `closed_by` o una tabla de eventos equivalente.
La regla de cierre debe estar definida antes de medir tasa de resolución.

### 7.4 Ejecuciones de IA y costo

Registrar una fila por ejecución del modelo:

- conversación y mensaje relacionado;
- workflow y execution ID de n8n;
- versión del prompt;
- proveedor y modelo;
- tokens de entrada, salida y total;
- duración;
- tools invocadas y resultado;
- estado y código de error;
- costo estimado en moneda base;
- fecha.

n8n debe enviar esta telemetría al backend de forma idempotente. Los precios del
modelo se versionan; no se debe recalcular historia usando la tarifa actual.

### 7.5 Calidad de Sofía

Combinar producción y evals:

- tasa de resolución y derivación;
- handoffs correctos e innecesarios;
- búsquedas con y sin resultados;
- contradicciones detectadas;
- respuestas corregidas por humanos;
- satisfacción o valoración manual;
- cumplimiento de estilo y políticas;
- costo por conversación y por lead ganado.

Las métricas de calidad necesitan etiquetas humanas o evals. No deben inferirse
solo porque una conversación no tuvo handoff.

### 7.6 Operación y salud

Integrar:

- errores de n8n;
- errores y backlog del worker Zernio;
- estado de entrega de mensajes;
- latencia webhook → respuesta;
- reintentos y duplicados;
- disponibilidad del número;
- alertas por umbral.

Los payloads crudos pueden contener datos personales. Los tableros deben usar
campos normalizados y aplicar una política de retención a logs técnicos.

## 8. Métricas completas por área

### Vendedores

- carga asignada y pendiente;
- tiempo hasta toma y primera respuesta;
- SLA cumplido;
- handoffs vencidos y reasignaciones;
- avance por etapas;
- tasa de conversión;
- tiempo hasta cierre;
- propiedades captadas y cerradas;
- distribución y equidad del round-robin.

### Sofía

- conversaciones y usuarios únicos;
- resolución automática;
- derivación y motivo;
- mensajes hasta resolución/handoff;
- latencia de respuesta;
- uso y éxito de tools;
- calidad por evals;
- errores por workflow/modelo;
- tokens y costo por conversación;
- costo por derivación y conversión.

### Consultas y leads

- volumen y tendencia por canal;
- origen con propiedad/general;
- toma, SLA y antigüedad;
- clasificación e intención;
- embudo histórico;
- conversión y tiempo por etapa;
- recontactos e impacto del seguimiento;
- pérdida y motivo cuando se incorpore.

### Propiedades

- inventario y altas;
- publicaciones y cierres por período;
- tiempo en mercado;
- consultas, leads y conversiones por propiedad;
- demanda por tipo, operación y zona;
- propiedades sin demanda;
- relación vistas → consultas cuando exista tracking web;
- rendimiento por propietario interno/vendedor.

## 9. Fases de implementación

### Fase A — Definiciones y baseline — implementada

- acordar fórmulas, períodos, zona horaria y cohortes;
- validar registros históricos y valores nulos;
- preparar consultas SQL de control;
- definir criterios de aceptación con datos conocidos.

### Fase B — MVP con datos actuales — implementada

- endpoints read-only;
- tests RLS con dos tenants y dos vendedores;
- filtros y agregaciones;
- pantalla Resumen y Consultas;
- checkpoint con resultados comparados contra SQL manual.

### Fase C — Vendedores, Sofía y propiedades

- completar endpoints y tabs;
- percentiles de tiempos;
- tablas comparativas;
- pruebas de rendimiento con volumen representativo.

### Fase D — Historial comercial

- migraciones de eventos de leads y propiedades;
- escritura transaccional desde todas las mutaciones;
- backfill únicamente de lo que pueda reconstruirse sin inventar fechas;
- métricas históricas y embudos reales.

### Fase E — Telemetría de IA y operación

- ejecuciones, tokens, costo y prompt versionado;
- errores n8n/Zernio;
- resultados de conversación;
- alertas y calidad.

Cada fase debe desplegarse y verificarse antes de iniciar la siguiente.

## 10. Pruebas y aceptación

Mínimos obligatorios:

- aislamiento RLS entre tenants;
- admin vs. vendedor;
- rangos de fecha y límites horarios;
- datos nulos y períodos vacíos;
- leads sin asignar y WhatsApp oculto mientras Sofía atiende;
- reasignaciones y handoffs vencidos;
- exactitud de medianas, percentiles y porcentajes;
- consultas sin duplicación por joins de mensajes/handoffs;
- tiempos de respuesta aceptables;
- comparación de cada KPI contra fixtures conocidos.

## 11. Decisiones pendientes

Antes de implementar la versión completa se debe acordar:

1. Qué significa exactamente “resuelta por Sofía”.
2. Qué evento determina primera respuesta humana.
3. Cuándo un lead se considera convertido y si puede reabrirse.
4. Motivos normalizados de pérdida y cierre.
5. Zona horaria configurable por tenant.
6. SLA esperado dentro y fuera del horario laboral.
7. Retención de telemetría, mensajes y payloads técnicos.
8. Acceso de vendedores a comparaciones con sus compañeros.
9. Exportación CSV y frecuencia de actualización.
10. Presupuesto y umbrales de alerta de IA.

## 12. Recomendación

Comenzar por las fases A y B. El MVP ya puede responder preguntas comerciales
útiles sin cambiar el modelo de datos. La instrumentación avanzada debe
agregarse después de validar qué indicadores usa realmente el equipo, evitando
guardar eventos o costos que luego no tengan una decisión asociada.
