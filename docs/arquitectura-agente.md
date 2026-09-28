# Arquitectura — agente de IA de calificación

**Última revisión contra código:** 2026-09-13

Este documento describe la implementación vigente. Los planes fechados explican
cómo se llegó a ella, pero pueden contener etapas o proveedores ya superados.

## 1. Responsabilidades

Sofía atiende conversaciones de WhatsApp y el probador web del panel. Consulta el
inventario en tiempo real, conserva contexto y, ante intención concreta o pedido
humano, deriva la conversación mediante el sistema de asignación del backend.

No hay fine-tuning. La conducta se define con el contrato versionado en
`agent-contract/` y un modelo con function calling.

| Componente | Responsabilidad actual |
|---|---|
| `back-lamelas` | identidad, tenant, RLS, leads, conversaciones, mensajes, resumen, propiedades, round-robin, handoffs, toma, eventos y cola Zernio |
| n8n | ejecución del modelo, llamada de tools, procesamiento de media, formato y envío de respuestas |
| Zernio | conexión oficial con WhatsApp y eventos del proveedor |
| `lamelas` | CRM, toma/liberación y probador web |
| `lamelas-web` | formularios públicos y links directos a WhatsApp; no aloja el chat de Sofía |

## 2. Entradas

### WhatsApp

```text
Zernio
  → POST /webhooks/zernio
  → verificación HMAC + deduplicación
  → channel_webhook_events
  → worker agrupa por cuenta/conversación
  → webhook n8n de Sofía
  → /v1/agent/*
  → envío por API Zernio
```

El buffer vive en Postgres y usa `ZERNIO_BUFFER_MS` (8 segundos por defecto).
Redis y el buffering de Kapso pertenecen a diseños anteriores.

### Web

El probador del panel llama un webhook sincrónico de n8n mediante
`AGENT_CHAT_WEBHOOK_URL`. Sus sesiones `prueba-*` se separan de las consultas
reales. El sitio público crea leads por formularios y no pasa por este flujo.

## 3. Flujo de una conversación

1. n8n abre o recupera la conversación. Para Zernio la identidad se compone de
   cuenta y conversación del proveedor; para el flujo legado/web se usa canal y
   referencia.
2. Registra el mensaje entrante.
3. Si `bot_activo` es falso, termina sin responder.
4. Carga resumen, catálogo y últimos mensajes.
5. El modelo puede llamar `buscar_propiedades`, `identificar_propiedad`,
   `ver_propiedad` y `derivar_a_vendedor`.
6. Antes de enviar por Zernio, el workflow vuelve a comprobar que el bot siga
   activo.
7. Envía y registra la salida. Periódicamente actualiza el resumen estructurado.

## 4. Handoff y toma

La decisión de asignación vive en el backend, dentro de una transacción. n8n no
elige vendedores. La derivación crea el handoff, asigna lead y conversación,
guarda una nota, emite `lead.assigned` y envía email al vendedor.

La toma puede venir de:

- el endpoint universal del lead o de la conversación en el panel;
- un `message.sent` de Zernio con `source = whatsapp_business_app`.

La primera toma es idempotente. Una salida `cloud_api` no representa a un
humano. Al tomar, la conversación pasa a `humano`, se cierran los handoffs
pendientes y Sofía queda en silencio.

## 5. Estados

```text
bot ──derivación──> esperando_humano ──toma──> humano
 │                         │
 │                         └──timeout──> nuevo handoff, sigue esperando
 └──────────────────────────────────────────> cerrada (operación explícita)
```

El timeout predeterminado es de 60 minutos hábiles. El cron excluye vendedores
ya intentados y reasigna al siguiente disponible.

## 6. Memoria y seguridad

El historial completo queda en `conversation_messages`. El modelo recibe el
resumen comprimido y una ventana reciente; no depende de la memoria volátil de
n8n. El mismo resumen alimenta el perfil del lead y la nota del handoff.

Toda consulta del agente usa una API key con scopes y contexto de tenant. RLS es
la autorización. Las tools de propiedades solo entregan información pública y
tienen que mantenerse libres de notas internas, ids de responsables y secretos.

## 7. Decisiones vigentes

- Búsqueda estructurada contra Postgres, no RAG, para precio y disponibilidad.
- Contrato, prompt y schemas versionados fuera de la UI de n8n.
- WhatsApp actual por Zernio; Kapso queda como legado.
- Round-robin compartido por derivaciones de Sofía y formularios generales.
- Formularios ligados a una propiedad asignan al usuario de esa propiedad.
- Modelo económico con tools; se escala solo con evidencia de evaluaciones.

## 8. Riesgos y deuda visible

| Riesgo | Estado actual |
|---|---|
| Respuesta automática después de una toma | Zernio vuelve a consultar estado antes de enviar; falta asegurar paridad del workflow web |
| Vendedor no toma | Hay reasignación; al agotar candidatos falta cierre o escalamiento |
| Dos handoffs pendientes | No existe todavía una restricción única parcial |
| Dos workers reclaman el mismo vencido | La selección del cron no reclama el handoff de forma atómica |
| Email fallido | La asignación no se revierte, pero el correo aún no tiene reintento durable |
| Divergencia n8n | Hay contrato y scripts, pero el JSON web debe regenerarse y probarse |
| Notificación del cron | El nodo adicional de n8n es `noOp`; el backend envía email al reasignar |
| Workers superpuestos | Las colas no reclaman filas antes del I/O; hacen falta claim/lease e idempotencia aguas abajo |
