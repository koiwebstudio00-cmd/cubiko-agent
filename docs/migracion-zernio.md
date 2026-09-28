# Migración / integración de Zernio — WhatsApp + Instagram para el agente de IA

**Fecha:** 2026-08-17 · **Estado histórico:** evaluación que desembocó en la adopción de Zernio el 2026-08-23
**Docs relacionados:** `plataformas-whatsapp.md` (decisión previa, la reabre este doc) · `arquitectura-agente.md` · `modelo-datos-agente.md` · `contrato-agente-api.md` · Backend: `../backend/webhooks.md`, `../backend/permisos-rls.md`, `../backend/CLAUDE.md`
**Fuente:** `/Users/dev0/koi/resources/zernio-docs.md` (doc oficial de Zernio, 103.711 líneas — API de mensajería/social media unificada estilo Ayrshare/Postiz)

> Este documento conserva la evaluación previa a la decisión. La integración de
> WhatsApp con Zernio ya existe en el código; Instagram sigue sin implementar.
> El estado operativo de cuentas, credenciales y despliegue debe verificarse en
> cada entorno y no se deduce del repositorio.

---

## 0. Resumen ejecutivo

- Zernio es una **capa de abstracción sobre las APIs nativas** de WhatsApp Business (Meta Cloud API) e Instagram (Graph API), no un proveedor de mensajería propio. El WABA sigue siendo nuestro, Meta sigue facturando templates y llamadas directo a la tarjeta del WABA — Zernio se mete en el medio como intermediario de conexión, envío/recepción y webhooks.
- **No resuelve el problema de multi-tenant por nosotros.** Un solo webhook por team, un solo secreto de firma; el mapeo `accountId (Zernio) → tenant_id (nuestro)` lo mantenemos nosotros, igual que hoy mantendríamos `phone_number_id (Meta) → tenant_id` con la integración directa. Ver §5.
- **Sí resuelve, de fábrica:** unificación WhatsApp + Instagram (mismo modelo de conversación/mensaje para los dos canales), reintentos/idempotencia de webhook ya armados, liveness check del número, sandbox gratis para desarrollo, SDKs oficiales, wrapper de Direct Send y de Conversion API de Meta.
- **Costo adicional real:** un plan de plataforma con billing propio (account-days, ver §2.3) encima de lo que ya cobra Meta. Con una sola inmobiliaria (Lamelas) el volumen es bajo — cae en el tier más caro ($6/account-day) pero con crédito free de $12/mes probablemente cubre el piloto.
- El campo `LeadCanal` en `back-lamelas/prisma/schema.prisma:131-139` **ya incluye `instagram` y `messenger`** — alguien ya anticipó este canal. Lo que falta es todo lo demás: `ConversacionCanal` (línea 157-162) solo tiene `whatsapp | web`, y el módulo `agent` (`routes.ts:125`, `service.ts:165`) tiene el canal hardcodeado a `"whatsapp" | "web"` en TypeScript. Ver §6 para el detalle completo de cambios.
- **La documentación de Zernio tiene dos contradicciones internas** sobre límites y comportamiento de webhooks (detalladas en §4.5) que hay que confirmar con soporte de Zernio antes de comprometer el diseño a ellas.

---

## 1. Qué es Zernio (actualizado)

No es un proveedor de WhatsApp puntual como Kapso — es una plataforma de "social media + messaging API" que cubre Bluesky, Discord, Facebook, Instagram, LinkedIn, Pinterest, Reddit, Slack, Snapchat, Telegram, Threads, TikTok, X, YouTube, más Ads, SMS, llamadas de voz y **WhatsApp Business** (esta última sin página de plataforma en el índice principal de la doc, pero con soporte completo vía API Reference — conexión, inbox, templates, calling).

### 1.1 Jerarquía de conceptos

```
Team (workspace de Koi Studio, dueño de facturación)
 └─ Profile   ← boundary de tenant. 1 profile = 1 inmobiliaria cliente
     └─ Account  ← una cuenta social conectada (ej. el número de WhatsApp de Lamelas, o su cuenta de Instagram)
```

- **Team**: todo el workspace de Zernio. Rate limits y el conteo de cuentas que dispara billing se computan a nivel team — o sea, **todas las inmobiliarias de Koi Studio comparten la misma escalera de tiers de billing** (dato a favor si se agregan más tenants: empujan el total a tiers más baratos).
- **Profile** (`profileId`): "the tenant boundary" según el glosario de Zernio, textual. Cada team nuevo arranca con un profile "Default"; para SaaS multi-cliente, Zernio recomienda **un profile por cliente**. Es el filtro de tenant en connect flow, listado de cuentas, analytics e inbox.
- **Account** (`accountId`): una cuenta social conectada, vive en exactamente un profile. El número de WhatsApp de Lamelas y su cuenta de Instagram serían **dos accounts dentro del mismo profile** de Lamelas.

Mapea razonablemente bien a nuestro modelo: `profile` ≈ `tenant_id`. Pero **no hay integración automática** — hay que guardar nosotros el mapeo `zernio_profile_id ↔ tenant_id` y `zernio_account_id ↔ tenant_id` en una tabla propia (ver §6.2).

### 1.2 Autenticación

- Base URL: `https://zernio.com/api/v1`.
- Header: `Authorization: Bearer sk_...` (no es un header custom tipo `X-Api-Key` como nuestras integraciones actuales — es Bearer estándar).
- Una sola API key alcanza para todo el team; los rate limits escalan con cantidad de cuentas conectadas, no con cantidad de keys.
- Existen **restricted keys** (`zrk_...`) con scope por resource group (`publishing, engagement, messages, contacts, analytics, ads, telephony, accounts, billing, webhooks`) y **scoped keys** (`scope: "profiles"` + `profileIds`, opcionalmente `permission: "read"`) para aislar por tenant. Relevante si en algún momento quisiéramos exponerle a cada inmobiliaria una key limitada a su propio profile en vez de una key única del lado del backend.

### 1.3 Billing de Zernio (separado de lo que cobra Meta)

- Modelo **usage-based por "account-day"**: cada cuenta conectada un día = 1 unidad, prorrateada. Fórmula: `costo_cuenta = tarifa_tier × (días_activos / días_del_mes)`.
- Tiers graduados **sobre el total del team**, no por cuenta: primeras 10 unidades/mes a $6, siguientes 90 a $3, resto a $1 sin tope.
- Crédito free de $12/mes flat sobre el total bruto (cubre ~2 cuentas en tier 1).
- Con Lamelas sola (2 cuentas: WhatsApp + Instagram, todo el mes) ≈ 60-62 account-days/mes ≈ 2 unidades → $12 bruto, cubierto por el crédito free. Prácticamente gratis en el piloto de un solo tenant.
- **Aparte y sin overlap:** Meta sigue facturando templates de WhatsApp y llamadas salientes directo al método de pago del WABA — Zernio no se mete en el medio de ese cobro (glosario: *"Meta bills template delivery and its per-minute calling fee directly to the WABA's payment method — never through Zernio"*).
- Número dedicado de WhatsApp: $3-$21/mes según país (facturado por Zernio, mismo mecanismo de account-day).

---

## 2. WhatsApp vía Zernio

### 2.1 Conectar el número — dos flujos

**(a) `POST /v1/connect/whatsapp/credentials`** — headless, con credenciales de Meta que ya tenemos (System User, token permanente, `wabaId`, `phoneNumberId`, `pin` opcional). Es el camino directo si el número **ya está en Cloud API** vía la Opción A de `plataformas-whatsapp.md` — no hace falta rehacer el Embedded Signup, solo pasarle a Zernio las credenciales ya generadas.

**(b) `GET /v1/connect/{platform}?platform=whatsapp&profileId=...`** — Embedded Signup estándar de Meta (OAuth), con parámetro `onboarding` propio de WhatsApp:
- `onboarding=api` → selector completo de WABA/número de Meta (para conectar un número que ya está en Cloud API en otro lado).
- `onboarding=business_app` (default) → coexistencia, "Connect existing WhatsApp Business app" (número compartido entre Cloud API y la app consumer).

Si el WABA tiene ≥2 números, hay un paso extra: `GET/POST /v1/connect/whatsapp/select-phone-number` para listar y elegir cuál vincular al profile. Con un solo número, se auto-completa en el callback.

**Para Lamelas:** dado que `plataformas-whatsapp.md` ya definió Meta Cloud API oficial directa como Opción A primaria y probablemente ya se recorrió (o se va a recorrer) el setup de Business Manager + System User + token permanente, **el flujo (a) es el más directo** — reusa exactamente esas credenciales sin pasar de nuevo por el Embedded Signup de Meta.

### 2.2 Envío de mensajes — misma regla de 24h que ya conocemos

Dos endpoints según el estado de la conversación (idéntico en espíritu a la regla de Meta que ya está documentada en `plataformas-whatsapp.md`):

- **`POST /v1/inbox/conversations`** — abrir conversación. Requiere `templateName` + `templateLanguage` + `templateParams` (WhatsApp no permite mensajes libres para abrir conversación — falta de template devuelve `TEMPLATE_REQUIRED`). Alternativa: **Meta Direct Send** (`category: "utility"`, sin `templateName`) si el WABA es elegible — abre conversación con un mensaje de utilidad sin plantilla pre-aprobada.
- **`POST /v1/inbox/conversations/{conversationId}/messages`** — una vez que el lead respondió (ventana de 24h abierta), mensajes libres, con soporte de `attachmentUrl`, `voiceNote` (nota de voz PTT), `buttons` (máx 3, interactivos), `interactive` (listas, CTA URL, Flows, ubicación, catálogo — espeja 1:1 el objeto `interactive` de Meta Cloud API), `location`, `contacts`, `replyTo` (con el `wamid`).

Idempotencia: header `Idempotency-Key` (UUID) — mismo key + mismo body devuelve la respuesta original (`Idempotent-Replayed: true`); mismo key + body distinto → `422`.

### 2.3 Diferencias operativas relevantes vs. Meta directo

| Ítem | Meta Cloud API directo (plan actual) | Vía Zernio |
|---|---|---|
| Descarga de media entrante | `fetch` directo a Graph API con el token | `GET /v1/whatsapp/media/{mediaId}` — **autenticado con la key de Zernio**, no es link público. Ojo: pasar la URL cruda a un browser o a una API de visión da `401` — es "el error de integración más común" según la doc. Media vive en el store de Meta (retención ~7 días); si Meta la borra, el endpoint falla `400` para siempre — hay que persistir los bytes apenas llega el webhook. |
| Verificación de liveness del número | Manual (probar un envío) | `GET /v1/whatsapp/number-info` — chequeo dedicado, útil para monitoreo/alertas si el número se desconecta de coexistencia desde el celular del vendedor |
| Eventos de conversión (CTWA) | Habría que implementar contra Conversions API de Meta a mano | `POST /v1/whatsapp/conversions` ya envuelto: reporta `LeadSubmitted`/`Purchase`/etc. usando el `ctwa_clid` capturado automáticamente del primer mensaje — relevante si algún día Lamelas corre anuncios de Click-to-WhatsApp |
| Sandbox de desarrollo | No hay — o se usa un número de prueba de Meta | Número compartido gratis de Zernio, 50 msgs/día, sin comprar/verificar número — útil para ambiente de staging de `back-lamelas` sin exponer el número real de Lamelas |
| Rate limits, errores | Los de Meta Graph API tal cual | Códigos de error normalizados por Zernio (tabla en §2.4) además de reenviar el error crudo de Meta en `platformError` |

### 2.4 Errores comunes documentados (WhatsApp)

| Error | Código Meta | Causa | Fix |
|---|---|---|---|
| Template not found | 132001 | Nombre/idioma no coincide | Verificar nombre exacto y language code |
| Invalid phone number | 131021 | Formato incorrecto | Usar E.164 |
| Re-engagement required | 131026 | Ventana de 24h expiró | Enviar template aprobado |
| Rate limit hit | 131047 | Envío muy rápido | Reducir frecuencia |
| Media download failed | 131052 | URL no accesible por WhatsApp | URL pública sin auth |
| Account locked | 131031 | WABA suspendida por Meta | Contactar soporte Meta |
| PIN mismatch en registro | 133005 | Número tiene PIN de 2 pasos propio, Zernio registró con default | `POST /v1/accounts/{id}/whatsapp/register` con el `pin` correcto |

---

## 3. Instagram vía Zernio

Esto es lo que **no existe** en ninguna de las tres opciones evaluadas en `plataformas-whatsapp.md` — es la razón principal para reabrir la decisión.

### 3.1 Conexión (OAuth)

Dos métodos, seleccionables con `loginMethod` en el connect flow:

- **`instagram_login`** (default): el usuario autoriza su cuenta profesional de Instagram directo, sin pasar por una Página de Facebook. Scopes relevantes para mensajería: `instagram_business_manage_messages` (DMs).
- **`facebook_login`**: autoriza vía una Página de Facebook vinculada; requiere paso extra de "secondary selection" (elegir la Página). Scope equivalente: `instagram_manage_messages`.

La doc es explícita: *"Publishing, analytics, comments and the inbox behave identically whichever method you use. The only difference is ads."* Como no necesitamos Meta Ads (fuera de alcance del proyecto), **conviene `instagram_login`** — un solo consentimiento nativo, sin selección de Página intermedia. Requisito previo: la cuenta de Instagram debe ser Business o Creator (no personal).

### 3.2 Inbox — Direct Messages

- Los mensajes en vivo llegan por **webhook** (`message.received`, mismo catálogo de eventos que WhatsApp — ver §4). Al conectar la cuenta, Zernio hace un **replay en background** del historial existente (hasta 500 conversaciones, 500 mensajes recientes c/u) — no dispara webhooks, hay que leerlo con `GET /v1/inbox/conversations` si se quiere precargar el historial. Los mensajes replayed llegan marcados como leídos.
- **Ventana de 24h**, igual que WhatsApp: para responder fuera de esa ventana, `messageTag: "HUMAN_AGENT"` + `messagingType: "MESSAGE_TAG"`. No hay mecanismo de "template" en Instagram — es la única forma documentada de reabrir.
- Envío soportado: texto, adjuntos (imagen/video/audio/PDF vía URL pública), quick replies (hasta 13), botones (hasta 3), carousels (hasta 10 elementos), reacciones.
- **Ice Breakers**: hasta 4 prompts que se muestran cuando alguien inicia un DM nuevo — útil para dar bienvenida automática al agente sin que el lead tenga que escribir primero ("Quiero info de una propiedad", "Hablar con un asesor", etc.).
- **Gotcha documentado y relevante:** si tras conectar la cuenta no aparece ningún historial de DM (pero los mensajes *nuevos* sí llegan), es porque la cuenta de Instagram del cliente tiene desactivado el acceso a mensajes en **Instagram → Settings → Website permissions → Connected tools** — hay que activarlo del lado de la cuenta de Lamelas antes de dar por buena la integración. Documentar este paso en `onboarding.md` si se avanza.
- Limitación de consentimiento de Meta: los datos de perfil del participante (`isFollower`, `followerCount`, etc.) solo están disponibles para gente que **ya escribió por DM** antes — para un commenter que nunca mandó DM, la API devuelve `unavailableReason: "consent_required"`. No afecta el flujo de calificación de leads en sí (que corre sobre DMs), solo si se quisiera automatizar respuestas a comentarios.

### 3.3 Qué NO permite (relevante para el caso de uso)

- No se puede crear un comentario top-level nuevo vía API (solo responder existentes) — irrelevante si el canal de entrada es DM, no comentarios.
- La doc no documenta un bloqueo explícito para que el negocio **inicie** una conversación de Instagram en frío (a diferencia de WhatsApp, que sí lo prohíbe sin template) — pero conviene no asumirlo y validar contra política de Meta antes de que el agente mande el primer mensaje sin que el lead haya escrito antes.

---

## 4. Webhooks — el punto de arquitectura central

### 4.1 El problema que ya tenemos hoy (con Meta directo)

`webhooks.md:78` en `back-lamelas` deja anotado: *"Entrantes (fuera de alcance): este documento cubre solo salientes. Los conectores entrantes del CRM (WhatsApp/Instagram/Messenger → alta de leads) se especifican cuando se construyan esos canales"* — es decir, el diseño del webhook entrante todavía no existe, ni para Meta directo ni para Zernio. Este documento es una buena oportunidad para especificarlo, sea cual sea el proveedor elegido.

### 4.2 Cómo lo resuelve Zernio — un solo endpoint, routing en la app

Textual de la doc (`/guides/tenant-inbox`): *"Conversations belong to connected accounts, and accounts live in the customer's profile, so `profileId` scopes an inbox to one tenant"* — pero el **payload del webhook trae `account`, no `profileId`** directamente. La resolución del tenant queda **enteramente de nuestro lado**.

```json
// POST a nuestro único endpoint, para CUALQUIER tenant/canal
{
  "id": "5f8e2a1c-...",              // event id, para dedupe
  "event": "message.received",
  "message": {
    "id": "665f...",
    "conversationId": "664a...",
    "platform": "whatsapp",           // o "instagram"
    "direction": "incoming",
    "text": "Hola, vi el depto de Barrio Norte",
    "sender": { "id": "...", "name": "...", "phoneNumber": "+549..." }
  },
  "account": { "id": "665f1c2e8b3a4d0012345678", "platform": "whatsapp" },
  "timestamp": "..."
}
```

Patrón de referencia que trae la propia doc de Zernio (Node.js, literal):

```typescript
// Un único endpoint, compartido por todos los tenants
export const POST = async (req: Request) => {
  const rawBody = await req.text();
  verifySignature(rawBody, req.headers.get('X-Zernio-Signature'));

  const event = JSON.parse(rawBody);
  if (await alreadyProcessed(event.id)) return Response.json({ ok: true }); // at-least-once

  await queue.enqueue(event);           // responder <5s, procesar aparte
  return Response.json({ ok: true });
};

// Worker, fuera del request
async function handleInboxEvent(event) {
  const tenant = await tenantByAccountId(event.account.id); // mapeo guardado al conectar la cuenta
  // ... dispatch por event.event
}
```

Esto es **el mismo problema que ya tendríamos con Meta directo** (ahí el mapeo sería `phone_number_id → tenant_id` leído de `entry[].changes[].value.metadata.phone_number_id`). Zernio no lo resuelve mágicamente — lo que aporta es un payload ya normalizado para dos canales (WhatsApp e Instagram comparten el mismo shape de evento) en vez de tener que parsear el formato crudo de Graph API de cada plataforma por separado.

**Consecuencia para la regla 2 del CLAUDE.md** ("toda query corre dentro del tenant-context"): el primer tramo del pipeline (recepción HTTP + verificación de firma + dedupe + enqueue) corre **necesariamente antes** de conocer el `tenant_id` — igual que hoy con cualquier webhook público. Hay que documentarlo explícitamente como excepción justificada (como ya lo son `health`/`login`), y solo entrar al tenant-context transaccional una vez resuelto el `tenant_id` en el worker.

### 4.3 Firma, idempotencia, reintentos

- **Firma**: header `X-Zernio-Signature` = HMAC-SHA256 hex lowercase del **raw body**, con un secreto configurado por webhook (`ZERNIO_WEBHOOK_SECRET`). Análogo a `X-Hub-Signature-256` de Meta, con una diferencia: Zernio no antepone `sha256=` al valor, es el hex plano.
- **Idempotencia**: `payload.id` (UUID) + header `X-Zernio-Event-Id`. Delivery **at-least-once** — el mismo evento puede llegar más de una vez, hay que deduplicar (insert con índice único antes de procesar, patrón ya usado en el proyecto para otros casos).
- **Reintentos**: backoff exponencial, hasta 7 intentos en ~51h, luego dead-letter sin reintento automático. Éxito = `2xx` en ≤5s.

### 4.4 Eventos relevantes para el agente

| Evento | Uso en el pipeline del agente |
|---|---|
| `message.received` | dispara el flujo de calificación (equivalente al WhatsApp Trigger de n8n hoy) |
| `conversation.started` | crear la conversación/lead si no existe (dedupeado por Zernio, dispara una vez por thread) |
| `message.delivered` / `message.read` | actualizar estado de entrega en `conversation_messages.meta` |
| `message.failed` | solo WhatsApp — marcar el mensaje saliente como fallido, alertar |
| `account.disconnected` | detectar token vencido / número desconectado — alertar antes de que el canal quede mudo sin que nadie se entere |
| `whatsapp.template.status_updated` | saber si un template quedó aprobado/rechazado sin polling manual del Business Manager |

### 4.5 ⚠️ Contradicciones detectadas en la doc de Zernio — confirmar antes de diseñar

1. **Límite de webhooks por team**: el glosario dice *"up to 10 per team"*; la API Reference de creación de webhooks dice *"Maximum 50 webhooks per user"* (unidad distinta: team vs. user). Si el real es 10/team, con Koi Studio operando múltiples inmobiliarias sobre un solo team conviene desde el día 1 usar **un único webhook con `events` amplio** y filtrar internamente (existe `disabledResourceGroups` para excluir categorías enteras), en vez de pensar en "un webhook por tenant".
2. **Auto-disable por fallas**: la página general de Webhooks dice *"Webhooks are never auto-disabled based on failure count"*; el schema y la API Reference de Create/Update dicen *"automatically disabled after 10 consecutive delivery failures"*. Para el diseño, asumir el escenario conservador (se puede desactivar solo) y monitorear `isActive` + `failureCount` proactivamente en vez de asumir entrega garantizada indefinida.

---

## 5. Comparación actualizada contra `plataformas-whatsapp.md`

| | Meta Cloud API directo | Kapso | Evolution API | **Zernio** |
|---|---|---|---|---|
| Cubre Instagram DMs | No (habría que integrar Graph API de Instagram aparte, a mano) | No documentado | No | **Sí, misma integración** |
| Resuelve multi-tenant en transporte | No (nosotros mapeamos `phone_number_id → tenant`) | Sí (tier Platform gestiona números de clientes) | Sí (multi-instancia nativo) | **No** — un webhook/team, mapeo `accountId → tenant` a nuestro cargo (igual que Meta directo) |
| Costo de plataforma | Ninguno, solo Meta | Plan Free/Pro/Platform | Gratis (infra propia) | Account-days ($6→$3→$1/unidad), cubierto por crédito free en piloto de 1 tenant |
| Madurez / riesgo proveedor | Bajo (es Meta) | Bajo, pero dependencia de empresa joven | Proyecto comunitario | Empresa joven, similar riesgo a Kapso — **pero la doc es notablemente más completa y con contradicciones menores, señal de producto con más superficie cubierta** |
| Sandbox de desarrollo | No | Sí (Free tier) | Sí (Baileys + chip descartable) | Sí (número compartido gratis) |
| Wrapper de Direct Send / Conversion API | A mano | No documentado | No | Sí, ya envuelto |
| Setup si el número ya está en Cloud API | — (es el estado actual) | Requiere reconectar vía su Embedded Signup | Requiere reconectar | **Reusa las credenciales existentes** (`connect/whatsapp/credentials`) sin re-hacer Embedded Signup |

**Lectura:** la comparación original en `plataformas-whatsapp.md` descartó Zernio compitiendo *solo* contra Kapso en WhatsApp puro, donde efectivamente pierde por madurez. El criterio cambia si el requisito es **WhatsApp + Instagram con un solo proveedor**: ahí Zernio es la única opción evaluada que no obliga a mantener dos integraciones separadas (una para WhatsApp, otra a mano contra Graph API de Instagram). El costo de esa cobertura es sumar una dependencia externa más (con su propio downtime) encima del WABA propio — el mismo tipo de riesgo que ya se aceptó para Kapso como contingencia.

---

## 6. Cambios concretos si se decide adoptar Zernio

Todo esto es propuesta, no implementación — para discutir antes de tocar código, según regla 10 del CLAUDE.md de `back-lamelas` (alcance nuevo requiere pedido explícito, que ya existe para el agente de WhatsApp desde 2026-07-28, pero Instagram todavía no está en `plan-mvp-backend.md`).

### 6.1 Prisma / migraciones (`back-lamelas`)

- `ConversacionCanal` (`schema.prisma:157-162`) hoy es `whatsapp | web` — falta agregar `instagram`. **Migración nueva** con `prisma migrate dev --create-only` (regla 4), no editar la aplicada.
- `LeadCanal` (`schema.prisma:131-139`) **ya tiene `instagram`** — no requiere cambio, alguien ya lo previó.
- Tabla nueva de mapeo tenant ↔ Zernio, candidata en `modules/integrations/` (dueño de credenciales de sistemas externos, según `contrato-agente-api.md` §0.2):
  ```sql
  create table zernio_accounts (
    id               uuid primary key default gen_random_uuid(),
    tenant_id        uuid not null,
    zernio_profile_id  text not null,
    zernio_account_id  text not null unique,   -- clave del join en el webhook entrante
    canal            text not null check (canal in ('whatsapp','instagram')),
    activo           boolean not null default true,
    creado_at        timestamptz not null default now()
  );
  ```
  Con RLS igual que el resto (contexto `admin` para gestión, contexto nuevo o `worker` para el proceso que resuelve el webhook).

### 6.2 Módulo `agent` (`back-lamelas/src/modules/agent`)

- `routes.ts:125` — `canal: z.enum(["whatsapp", "web"])` → agregar `"instagram"`.
- `service.ts:165-166, 201, 225` — el tipo `"whatsapp" | "web"` y la lógica que asume `canal === "whatsapp"` para setear `telefono`/nombre provisorio necesitan una tercera rama para Instagram (no hay teléfono, hay `username`/`accountId` de Instagram — probablemente no completar `telefono` y usar `canal_ref` como identificador del hilo, igual que hoy).
- Nuevo endpoint de ingesta: `POST /webhooks/zernio` (fuera de `/v1/agent`, sin API key — la seguridad es la firma HMAC de Zernio, patrón consistente con cómo `webhooks.md` ya distingue salientes autenticados por firma). Implementa exactamente el patrón de §4.2: verificar firma → dedupe por `event.id` → encolar → responder `200` en <5s → worker resuelve `accountId → tenant_id` contra `zernio_accounts` → recién ahí entra al tenant-context (regla 2) y llama a la lógica existente de `POST /v1/agent/conversations` + `.../messages`.

### 6.3 Docs a actualizar en `lamelas-agent`

| Doc | Cambio |
|---|---|
| `plataformas-whatsapp.md` | Agregar Zernio como opción D (o revisar el descarte), con la nota de que el criterio cambió al sumar Instagram al alcance |
| `arquitectura-agente.md` §3 (Componentes) | Agregar fila "Canal Instagram" y actualizar "Canal WhatsApp" si se adopta Zernio como capa de I/O en E2 |
| `contrato-agente-api.md` §3.2 | `canal` pasa a aceptar `whatsapp | web | instagram` |
| `modelo-datos-agente.md` §1 | El `check` de `conversations.canal` debe incluir `instagram` |
| `plan-mvp-backend.md` / CLAUDE.md regla 10 | La excepción vigente dice "agente de IA sobre WhatsApp" (2026-07-28) — si se avanza con Instagram, sumar pedido explícito y actualizar la regla en el mismo ciclo, como ya se hizo para WhatsApp |

### 6.4 No implica romper nada existente

n8n (E1) sigue hablando WhatsApp Trigger nativo hoy — introducir Zernio no requiere tocar ese flujo hasta que se decida migrar E2 a usarlo como capa de I/O; puede convivir como piloto sin afectar el respaldo E2b descrito en `arquitectura-agente.md` §2.

---

## 7. Preguntas abiertas antes de decidir

1. ¿El pedido de Instagram es firme para esta fase, o es "nice to have"? Si es firme, Zernio (o construir Instagram a mano contra Graph API) es indispensable — ninguna de las tres opciones previas lo cubre.
2. Confirmar con soporte de Zernio las dos contradicciones de §4.5 (límite de webhooks, auto-disable) antes de comprometer el diseño de "un solo webhook" a sus garantías documentadas.
3. ¿El número de WhatsApp de Lamelas ya pasó por el setup de Meta Business Manager + System User (Opción A de `plataformas-whatsapp.md`)? Si sí, conectar por credenciales (`connect/whatsapp/credentials`) es trabajo de horas, no de días.
4. Decisión de alcance formal: si se adopta, actualizar `plan-mvp-backend.md` y la regla 10 del CLAUDE.md en el mismo ciclo (mismo patrón que se siguió para aprobar WhatsApp el 2026-07-28), dejando registrado el pedido explícito de Instagram.
