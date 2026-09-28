# Contrato de API — `integrations` y `agent`

**Cliente:** Koi Studio / Inmobiliaria Lamelas
**Versión:** 3.1 · **Última revisión contra código:** 2026-09-14

Este documento describe el contrato implementado entre n8n, `back-lamelas` y
el panel. La especificación general de la API vive en
`back-lamelas/docs/api-spec.md`; ante una diferencia, mandan las rutas y schemas
del backend.

## 1. Autenticación

n8n usa `X-Api-Key`; no usa cookies ni identidad de usuario. La key queda ligada
a un tenant y puede tener estos scopes:

| Scope | Acceso |
|---|---|
| `export:read` | endpoints públicos de exportación de propiedades |
| `agent:read` | propiedades, catálogo, contexto y vendedores del agente |
| `agent:write` | conversaciones, mensajes, resumen, handoff, disponibilidad y cron |

La API key completa se muestra una sola vez. En las rutas del agente, el
middleware crea el contexto RLS con el tenant de esa key. El rate limit actual es
de 600 requests por minuto y key fuera de test.

El panel administra keys con sesión de administrador:

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/v1/integrations/api-keys` | Lista keys activas sin revelar el secreto |
| POST | `/v1/integrations/api-keys` | Crea una key y devuelve el secreto una vez |
| DELETE | `/v1/integrations/api-keys/:id` | Revoca |
| GET | `/v1/integrations/scopes` | Catálogo de scopes |
| GET/POST/DELETE | `/v1/api-keys...` | Alias compatible del CRUD |

## 2. Propiedades y tools de lectura

Todas requieren `agent:read`.

### `GET /v1/agent/properties`

Implementa `buscar_propiedades`. Parámetros opcionales:

- texto y ubicación: `q`, `zona`, `zonas` (lista separada por coma),
  `ciudad`;
- negocio: `operacion`, `tipo`, `estado`, `moneda`;
- alquiler: `mascotas`, `amoblado`;
- precio y características: `precio_min`, `precio_max`, `ambientes`,
  `ambientes_exactos`, `dormitorios_min`, `dormitorios_max`;
- memoria de descartes: `excluir_ids`, `excluir_slugs`;
- paginación: `sort`, `page`, `limit` (default 5, máximo 20).

Los query params vacíos que manda n8n se eliminan antes de validar. La búsqueda
devuelve opciones públicas, con precio de consulta, link y foto, y no expone
notas ni responsable. Por defecto la tool no debe ofrecer unidades no
disponibles.

### `GET /v1/agent/properties/identify?referencia=...`

Implementa `identificar_propiedad`. Resuelve texto, dirección, id, slug o URL
propia. No descarga URLs externas. Puede responder `identificada`,
`ambigua` o `no_identificada`, con candidatos cuando corresponde.

### `GET /v1/agent/properties/:idOrSlug`

Implementa `ver_propiedad`. Recupera una unidad conocida aunque esté reservada
o vendida, para informar el estado real.

### `GET /v1/agent/properties/catalog`

Devuelve tipos y ubicaciones del tenant. El mismo catálogo se incluye en el
contexto del modelo.

## 3. Conversaciones del agente

### `POST /v1/agent/conversations` · `agent:write`

Abre o recupera una conversación activa.

```json
{
  "canal": "whatsapp",
  "canal_ref": "+5493815551234",
  "nombre": "Marcela",
  "property_id": null,
  "mensaje": "opcional",
  "channel_account_id": "uuid-opcional",
  "provider_conversation_id": "id-opcional"
}
```

`channel_account_id` y `provider_conversation_id` deben enviarse juntos y solo
aplican a WhatsApp. Con esos campos, la idempotencia usa la identidad del
proveedor; sin ellos usa `(canal, canal_ref)`. Esto evita mezclar conversaciones
de cuentas distintas que comparten un número o contacto.

Responde 201 si creó lead y conversación, o 200 si recuperó una existente:

```json
{
  "conversation": {
    "id": "uuid",
    "estado": "bot",
    "bot_activo": true,
    "resumen": null,
    "creada_at": "..."
  },
  "lead": {
    "id": "uuid",
    "nombre": "Marcela",
    "estado": "nueva",
    "assigned_to": null,
    "canal": "whatsapp",
    "canal_ref": "+5493815551234"
  },
  "creada": true
}
```

Abrir una conversación nueva crea el lead sin asignar. La asignación ocurre al
derivar. `bot_activo` combina el estado de la conversación con el interruptor
global del tenant: solo es `true` cuando `estado=bot` y `agente_activo=true`.
El workflow debe usar este valor y terminar en silencio cuando sea `false`.

### `POST /v1/agent/conversations/:id/messages` · `agent:write`

Registra de 1 a 20 mensajes:

```json
{
  "mensajes": [{
    "rol": "lead",
    "tipo": "texto",
    "contenido": "Hola",
    "media_url": "https://.../opcional",
    "meta": {}
  }]
}
```

Roles: `lead | agente_ia | vendedor | sistema`. Tipos:
`texto | audio | imagen | documento | plantilla`.

En WhatsApp con identidad Zernio, registrar un mensaje normal `agente_ia`
programa el primer seguimiento a dos horas. Registrar un mensaje `lead` cancela
cualquier etapa pendiente. Los mensajes automáticos los registra el worker con
`meta.automatic_followup=true`; n8n no debe generar ese indicador.

### `GET /v1/agent/conversations/:id/context?k=20` · `agent:read`

Devuelve conversación, resumen, catálogo, últimos mensajes y lead. `k` admite
1–100 y por defecto vale 20. El workflow debe terminar en silencio si
`conversation.bot_activo` es falso. `mensajes_total` informa el total sin
aplicar `k`; `mensajes_desde_resumen` cuenta los posteriores a `resumen_at` y
se usa para actualizar la memoria cada diez mensajes.

El administrador cambia el interruptor global mediante
`PATCH /v1/tenants/current` con `{ "agente_activo": false }` o `true`. Apagarlo
cancela los seguimientos pendientes sin cambiar las conversaciones de `bot` a
`humano`; al reactivarlo, una conversación que siga en `bot` podrá atenderse
desde su próximo mensaje entrante.

### `PUT /v1/agent/conversations/:id/resumen` · `agent:write`

Body: `{ "resumen": <schema> }`. Guarda memoria y extrae el perfil consultable.
Una clasificación `potencial` actualiza también `lead.clasificacion`. Un
`fantasma` propuesto por el modelo no se persiste: esa transición queda
reservada a la secuencia automática completa o a una acción humana del panel.

El schema tolera datos parciales y contiene:

- `nombre`, `operacion`, `propiedades_interes[]`, `presupuesto`,
  `forma_de_pago`, `urgencia`, `detalles_importantes[]`;
- `estado_conversacion`, `proximo_paso_sugerido`, `temperatura`,
  `clasificacion`;
- `perfil`: tipo, ciudad, zonas, presupuesto numérico, moneda, dormitorios y
  `property_id`.

## 4. Handoff y vendedores

### `POST /v1/agent/conversations/:id/handoff` · `agent:write`

```json
{
  "motivo": "visita",
  "resumen": {}
}
```

Motivos: `visita | reserva | tasacion | pedido_humano |
fuera_de_alcance`. El resumen es opcional.

El backend:

1. sincroniza usuarios `agente` activos con `vendedores_agente`;
2. elige uno disponible con bloqueo `FOR UPDATE SKIP LOCKED`;
3. actualiza el turno y contador;
4. pasa conversación a `esperando_humano` y lead a `en_contacto`;
5. crea handoff `pendiente`, nota del agente y evento `lead.assigned`;
6. después del commit, envía email al vendedor.

La respuesta incluye handoff, vendedor (`id`, `nombre`, `email`),
conversación y lead. n8n no elige al vendedor.

El orden del reparto es `ultimo_asignado_at ASC NULLS FIRST`,
`leads_asignados_count ASC` y desempate aleatorio. Solo considera vendedores
habilitados y usuarios que continúan activos en el tenant.

El evento saliente se crea por outbox dentro de la transacción. El email SMTP se
prepara durante la operación y se envía después del commit, por lo que una
demora del servidor de correo no mantiene locks ni revierte la asignación.

### Seguimiento automático por silencio

El backend ejecuta la cadencia `+2 h / +2 h / +2 h` con reloj continuo. Los dos
textos se configuran por tenant desde el panel. Al final, si el lead nunca
respondió, lo marca `fantasma`, lo asigna por el round-robin y crea un handoff
con `motivo=seguimiento_sin_respuesta` y `reasignable=false`.

Ese handoff no entra en `/agent/handoffs/vencidos`: queda con el primer vendedor
asignado. Una respuesta del lead, una toma humana o marcarlo manualmente como
fantasma cancela el seguimiento. La marca manual no dispara reparto.

### Vendedores

| Método | Ruta | Scope | Descripción |
|---|---|---|---|
| GET | `/v1/agent/vendedores` | `agent:read` | Sincroniza y lista reparto |
| PATCH | `/v1/agent/vendedores/:id` | `agent:write` | Cambia `activo` |

### `POST /v1/agent/handoffs/vencidos` · `agent:write`

El cron llama esta ruta. El backend calcula 60 minutos hábiles por defecto,
cierra el intento vencido como `timeout_reasignado` y elige otro vendedor,
excluyendo a todos los ya intentados.

Si la conversación ya no espera a un humano, cierra el handoff sin reasignar. Si
no quedan vendedores, devuelve `sin_vendedores_disponibles`; hoy no existe
escalamiento automático ni transición final. El nodo adicional de notificación
del workflow es actualmente `noOp`, aunque el backend envía el email de la
nueva asignación.

## 5. Panel y toma humana

Estas rutas usan cookie de sesión y RLS, no API key:

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/v1/conversations` | Lista por lead/estado con paginación |
| GET | `/v1/conversations/:id/messages` | Historial; `after` habilita polling incremental |
| POST | `/v1/conversations/:id/take` | Toma universal, conversación a humano |
| POST | `/v1/conversations/:id/release` | Devuelve la conversación al bot |
| POST | `/v1/leads/:id/take` | Toma universal desde la ficha del lead |

La toma conserva el primer registro de forma idempotente, asigna el lead al
usuario que toma, pone la conversación en `humano` y cierra handoffs
pendientes. Un agente solo puede tomar lo permitido por RLS y por las reglas
fail-fast del servicio.

Zernio también puede originar la toma: un `message.sent` con
`source = whatsapp_business_app` registra mensaje de vendedor, cierra el
handoff y guarda `tomado_origen = whatsapp_business_app`. Como el evento puede
no identificar al usuario, `tomado_por` puede ser nulo. `source = cloud_api`
no cuenta como toma.

## 6. Relación con formularios web

Los formularios de `lamelas-web` no llaman estas rutas del agente:

- con `property_id`, el CRM asigna al usuario de la propiedad;
- sin `property_id`, usa el mismo round-robin de `vendedores_agente`;
- si no hay agentes activos, crea sin asignar y notifica a administradores.

El probador web de Sofía sí usa `/v1/agent/*` a través de n8n y genera sesiones
`prueba-*`.

## 7. Webhook Zernio

`POST /webhooks/zernio` se monta antes de `express.json()` para verificar HMAC
sobre el body crudo. Deduplica por id, encola y responde rápido. El worker:

- agrupa `message.received` por cuenta y conversación;
- despacha el lote a `N8N_WHATSAPP_WEBHOOK_URL`;
- procesa `message.sent` para distinguir automatización e intervención humana;
- reintenta eventos fallidos según la política del repositorio.

La identidad de cuenta se resuelve antes de entrar al tenant-context.

## 8. Eventos

- `lead.created`: altas manuales, formularios y conversaciones nuevas.
- `lead.updated`: cambios de lead y primera toma.
- `lead.assigned`: derivación o reasignación de Sofía.

Los POST salientes de webhooks se ejecutan en el worker de outbox, nunca inline
con la operación de negocio.

## 9. Límites contractuales actuales

- No hay conector para Instagram ni Messenger.
- No hay chat público en `lamelas-web`.
- No hay máximo de “30 vendedores” codificado.
- No hay unicidad parcial que impida dos handoffs pendientes por conversación.
- El cron no reclama un handoff vencido de forma atómica entre varios procesos.
- El estado `cerrada` existe, pero el flujo normal no cierra automáticamente.
- Los tests locales de los workflows no sustituyen una ejecución contra n8n,
  OpenAI, Zernio y SMTP.
