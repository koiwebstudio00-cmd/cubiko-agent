# Cómo funciona Sofía — estado actual

**Última revisión contra código:** 2026-09-13

Este es el documento operativo canónico del agente. Los planes y auditorías con
fecha conservan el contexto de decisiones anteriores, pero no reemplazan esta
descripción.

El contrato de Sofía define el mismo prompt y las mismas herramientas para los
dos canales de conversación. El backend `back-lamelas` conserva la identidad,
el historial, el resumen, la asignación y la toma; n8n ejecuta el modelo y las
herramientas. El JSON web versionado todavía está detrás del contrato y se
señala como límite hasta regenerarlo y probarlo.

## Canales y piezas activas

| Entrada | Recorrido actual |
|---|---|
| WhatsApp | Zernio → `POST /webhooks/zernio` → cola y buffer de Postgres → workflow `lamelas-agente-zernio` → API del agente → respuesta por Zernio |
| Probador web del panel | Acción de servidor del panel → webhook sincrónico `lamelas-agente-web` → API del agente → respuesta al panel |
| Formularios del sitio público | Sitio → `POST /v1/public/:tenant_slug/leads` → CRM; no pasan por Sofía |
| Alta manual | Panel → `POST /v1/leads` → CRM; no pasa por Sofía |

El sitio público no tiene hoy un widget de chat. Sus formularios general y de
propiedad crean leads directamente. El chat web existe como probador interno del
panel y usa sesiones con prefijo `prueba-`, separadas de las consultas reales.

Los artefactos versionados en `n8n/` son:

- `lamelas-agente-zernio.json`: WhatsApp actual.
- `lamelas-agente-web.json`: probador web sincrónico.
- `lamelas-agente-vencidos.json`: cron que procesa handoffs vencidos.
- `lamelas-agente.json`: integración Kapso legada; no es la fuente del flujo
  Zernio.

## Herramientas de Sofía

El contrato vigente define cuatro tools:

- `buscar_propiedades`: busca inventario disponible con filtros de texto,
  operación, tipo, ubicación, precio y características.
- `identificar_propiedad`: intenta resolver una referencia libre o un enlace y
  distingue coincidencia confirmada, ambigua o inexistente.
- `ver_propiedad`: recupera una unidad conocida por id o slug, incluso si ya no
  está disponible, para comunicar su estado real.
- `derivar_a_vendedor`: solicita el handoff con un motivo permitido y un resumen
  estructurado.

El workflow también abre o recupera la conversación, registra mensajes, carga el
contexto y actualiza periódicamente el resumen del lead. Nunca debe describir
precio o disponibilidad sin consultar las tools.

## Conversación de punta a punta

1. El backend abre la conversación de forma idempotente por proveedor, cuenta y
   referencia externa. Si no existe, crea un lead sin asignar y su conversación.
2. Sofía conversa, consulta el inventario y conserva un resumen estructurado con
   búsqueda, presupuesto, urgencia, temperatura y clasificación.
3. Ante visita, reserva, tasación, pedido humano o consulta fuera de alcance,
   llama a `derivar_a_vendedor`.
4. El backend elige vendedor, pasa la conversación a `esperando_humano`, deja el
   lead en `en_contacto`, crea el handoff, guarda el resumen como nota y envía el
   email de asignación.
5. Cuando una persona toma la consulta, la conversación pasa a `humano` y Sofía
   deja de responder.

Los estados de conversación implementados son `bot`, `esperando_humano`,
`humano` y `cerrada`. El flujo normal de n8n no cierra automáticamente una
conversación al terminar el intercambio.

## Asignación: tres caminos distintos

### Formulario asociado a una propiedad

Se asigna a `property.userId`, es decir, al usuario que cargó la propiedad. No
participa del round-robin. El código actual no vuelve a validar en ese momento
que ese usuario siga activo o tenga rol agente.

### Formulario general del sitio

Sin `property_id`, el backend sincroniza vendedores y usa el mismo turno de
`vendedores_agente` que las derivaciones de Sofía. Si no hay agentes activos,
crea el lead sin asignar y avisa por email a los administradores activos.

### Derivación de Sofía

El round-robin considera usuarios del tenant con `rol = agente`,
`estado = activo` y disponibilidad activa en `vendedores_agente`. Ordena por:

1. `ultimo_asignado_at ASC NULLS FIRST`;
2. `leads_asignados_count ASC`;
3. desempate aleatorio.

La selección usa bloqueo de fila con `FOR UPDATE SKIP LOCKED`. Al asignar,
actualiza la fecha y aumenta el contador. En una reasignación excluye a todos
los vendedores que ya recibieron ese handoff.

Los administradores pueden ver y operar consultas, pero no forman parte del
round-robin por el solo hecho de ser administradores.

## Toma y timeout

Una consulta puede tomarse desde los endpoints universales del panel
(`POST /v1/leads/:id/take` o `POST /v1/conversations/:id/take`). En WhatsApp,
el backend también registra automáticamente la toma cuando Zernio informa un
`message.sent` con `source = whatsapp_business_app`. Un mensaje con
`source = cloud_api` no cuenta como intervención humana.

El primer registro de toma es idempotente y conserva `tomadoAt`, `tomadoPor` y
`tomadoOrigen`. La intervención de WhatsApp Business App puede no identificar a
la persona física, por lo que `tomadoPor` puede quedar en `null`.

El cron consulta `POST /v1/agent/handoffs/vencidos`. Un handoff pendiente que
supera 60 minutos hábiles —por defecto lunes a viernes de 9 a 19, UTC−3— se
reasigna al siguiente agente que todavía no lo haya recibido. Si la conversación
ya fue tomada o dejó de esperar humano, el handoff se cierra sin reasignar.

## Visibilidad y datos públicos

RLS es la autorización efectiva. El contexto del agente está acotado al tenant
de su API key. Un agente humano ve sus leads asignados y los permitidos por las
policies; mientras Sofía atiende un WhatsApp sin asignar, ese lead no aparece
como libre para todos los agentes. Un administrador ve el tenant completo.

Las tools de propiedades exponen únicamente campos públicos. No incluyen notas
internas, `user_id`, hashes ni tokens. La búsqueda devuelve solo disponibles;
el detalle puede devolver reservadas o vendidas para informar el estado real.

## Configuración del backend

Variables relevantes:

- `N8N_WHATSAPP_WEBHOOK_URL`: destino al que el worker entrega el lote Zernio.
- `ZERNIO_BUFFER_MS`: ventana de agrupación, 8000 ms por defecto.
- `HANDOFF_TIMEOUT_MIN`: 60 minutos hábiles por defecto.
- `LABORAL_DESDE`, `LABORAL_HASTA`, `LABORAL_DIAS` y `TZ_OFFSET_HORAS`:
  calendario usado por el timeout.

## Límites conocidos del código actual

- Si todos los vendedores ya fueron intentados, el backend devuelve
  `sin_vendedores_disponibles`, pero todavía no escala a un supervisor ni saca
  por sí solo al lead del estado de espera.
- El nodo `notificar_vendedor` del workflow de vencidos es hoy un `noOp`; la
  reasignación del backend sí envía el email al nuevo vendedor.
- El email de handoff se envía después del commit; si SMTP falla la asignación
  queda confirmada y el error se registra, pero todavía no hay reintento durable.
- El JSON versionado del workflow web no está garantizado como equivalente al
  flujo Zernio: el generador ya incorpora la tool de identificación, pero el
  artefacto web debe regenerarse y validarse antes de promoverlo.
- No existe todavía una restricción de base que impida dos handoffs pendientes
  para una misma conversación, ni un reclamo atómico del cron entre procesos.
- Los workers saliente y Zernio leen pendientes sin claim/lease atómico y sus
  intervalos pueden superponerse. Con lentitud o varias réplicas puede haber
  despachos duplicados; la deduplicación aguas abajo sigue siendo necesaria.
