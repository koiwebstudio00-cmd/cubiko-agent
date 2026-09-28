# Modelo de datos — agente de IA

**Última revisión contra `back-lamelas/prisma/schema.prisma`:** 2026-09-14

El agente usa el CRM multi-tenant existente. n8n nunca accede a Postgres
directamente: consume `/v1/agent/*` con una API key y el backend ejecuta las
queries dentro del contexto RLS del tenant.

## 1. Entidades principales

### `conversations`

Une un lead con una conversación de canal. Campos relevantes:

- identidad: `tenant_id`, `lead_id`, `canal`, `canal_ref`;
- identidad Zernio: `channel_account_id` y `provider_conversation_id`;
- control: `estado` (`bot | esperando_humano | humano | cerrada`) y
  `vendedor_id`;
- seguimiento durable: paso, vencimiento, claim y fecha del último mensaje del
  lead;
- perfil consultable: `intencion`, `tipo_propiedad[]`, `ciudad`, `zonas[]`,
  presupuestos, moneda, dormitorios, propiedad y temperatura;
- memoria: `resumen`, `resumen_at` y timestamps.

Las conversaciones activas de proveedor son únicas por
`(channel_account_id, provider_conversation_id)`. Las entradas sin identidad de
proveedor conservan la unicidad activa por `(canal, canal_ref)`.

### `conversation_messages`

Historial auditable con tenant, conversación, rol, tipo, contenido, media,
`provider_message_id`, metadatos y fecha. La identidad de mensaje del proveedor
permite deduplicar eventos reenviados.

Roles: `lead | agente_ia | vendedor | sistema`.

Tipos: `texto | audio | imagen | documento | plantilla`.

### `vendedores_agente`

Estado del reparto por usuario y tenant:

- `activo`: disponibilidad específica para el agente;
- `ultimo_asignado_at`: eje principal del turno;
- `leads_asignados_count`: segundo criterio y métrica acumulada.

La sincronización incorpora usuarios con rol `agente` y estado `activo`. Un
administrador no entra automáticamente en el reparto.

### `handoffs`

Audita cada intento de asignación: tenant, conversación, vendedor, motivo,
resultado, fecha de asignación y fecha de toma. Resultados posibles:
`pendiente | tomado | timeout_reasignado | rechazado`.

`reasignable=false` identifica el handoff final de un seguimiento sin respuesta:
el cron de vencidos no lo mueve a otro vendedor.

El esquema actual permite más de un registro `pendiente` por conversación; la
prevención depende hoy del servicio y no de una restricción única de base.

## 2. Integración Zernio

### `channel_accounts`

Mapea tenant y canal con el perfil y la cuenta Zernio. `zernio_account_id` es
único y permite que el worker resuelva el tenant antes de entrar al contexto RLS.
También conserva nombre/teléfono visibles, estado, modo de conexión, desconexión
y usuario que conectó la cuenta.

Hoy el canal implementado es WhatsApp.

### `channel_webhook_events`

Cola de entrada sin `tenant_id`, porque el handler todavía no conoce el tenant.
Guarda id único de evento Zernio, tipo, payload, estado, intentos, error y
timestamps.

El worker resuelve la cuenta, agrupa `message.received` por cuenta y
conversación al superar `ZERNIO_BUFFER_MS`, y procesa eventos de salida para
detectar intervención desde WhatsApp Business App.

### Seguimientos en `conversations`

- `seguimiento_paso`: `0` sin pendiente, `1` y `2` para los mensajes, `3` para
  la clasificación/asignación final;
- `seguimiento_vencimiento`: próximo instante ejecutable;
- `seguimiento_reclamado_at`: lease que impide dos workers simultáneos;
- `ultimo_mensaje_lead_at`: permite cancelar y descartar recontactos atrasados.

Los textos y el interruptor viven en `tenants`. Los mensajes enviados quedan en
`conversation_messages` con `automatic_followup` y el número de paso en `meta`.

`tenants.agente_activo` es un control distinto del interruptor de seguimientos:
el backend lo combina con `conversations.estado` para calcular
`conversation.bot_activo`. Apagarlo conserva el estado individual de cada chat,
pero cancela sus seguimientos pendientes y hace que el workflow no responda.

## 3. Relación con `leads`

- Abrir una conversación nueva crea un lead del canal correspondiente sin
  asignar.
- Derivar pasa el lead a `en_contacto`, asigna vendedor y crea una nota de
  origen `agente`.
- La toma se guarda en el lead con `tomado_at`, `tomado_por` y
  `tomado_origen` (`panel | whatsapp_business_app | sistema`).
- Una toma desde WhatsApp Business App puede tener `tomado_por = null`, porque
  el proveedor no siempre identifica a la persona del equipo.
- Formularios web con propiedad asignan al usuario de la propiedad; formularios
  generales comparten `vendedores_agente` con Sofía.

## 4. Round-robin

La selección sincroniza agentes activos y bloquea la fila elegida con
`FOR UPDATE SKIP LOCKED`. Considera `vendedores_agente.activo = true` y el
usuario aún activo en el mismo tenant. Ordena por última asignación, contador y
desempate aleatorio.

En timeout se excluyen todos los vendedores presentes en handoffs anteriores de
la conversación. Si no queda ninguno, el servicio reporta
`sin_vendedores_disponibles`; el estado final todavía requiere una política de
escalamiento.

## 5. Timeout y toma

El default es 60 minutos hábiles, calculados con la franja y días configurados.
El cron de n8n invoca `POST /v1/agent/handoffs/vencidos`.

Tomar desde el panel o responder desde WhatsApp Business App cambia la
conversación a `humano`, cierra handoffs pendientes y conserva la primera toma
del lead de forma idempotente.

## 6. Autorización

Las tablas de negocio llevan tenant y policies RLS. El webhook ingresa en una
cola global mínima; el worker solo entra al tenant-context después de resolver
`channel_accounts`. El contexto `agent` proviene de la API key y el panel usa
la sesión del usuario.

Las migraciones SQL son la fuente efectiva de índices, checks y policies; Prisma
es el mapa de aplicación.
