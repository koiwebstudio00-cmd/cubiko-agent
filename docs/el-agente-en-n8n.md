# El agente en n8n — implementación vigente

**Última revisión contra los JSON y scripts:** 2026-09-14

Este documento describe el rol actual de n8n. La explicación original basada en
`giacosa`, Redis y Kapso quedó superada; el artefacto Kapso se conserva como
legado, pero WhatsApp opera mediante Zernio y el backend.

## 1. Principio

n8n orquesta el modelo y las llamadas HTTP. La lógica de negocio crítica vive en
`back-lamelas`: identidad, tenant, RLS, find-or-create, historial, búsqueda,
round-robin, handoffs, toma y timeout.

El prompt, las cuatro tools y el schema del resumen viven en
`agent-contract/`. La UI de n8n no es la fuente de verdad.

## 2. Workflow Zernio

```text
Webhook interno desde el worker
  → normalizar lote y media
  → POST /v1/agent/conversations
  → POST /v1/agent/conversations/:id/messages
  → ¿bot_activo?
      no → fin
      sí → GET /context
           → AI Agent
              ├ buscar_propiedades
              ├ identificar_propiedad
              ├ ver_propiedad
              └ derivar_a_vendedor
           → partir respuesta
           → volver a consultar estado
           → ¿bot sigue activo?
               no → fin
               sí → enviar por Zernio
                    → registrar salida
                    → actualizar resumen
```

La comprobación previa al envío es obligatoria. Entre la generación del modelo y
la salida puede producirse una derivación o una intervención humana; en ese caso
la respuesta automática se descarta.

El buffering no ocurre en n8n. El worker del backend agrupa eventos Zernio en
Postgres por cuenta y conversación durante `ZERNIO_BUFFER_MS`.

Los adjuntos se separan antes de descargar: audio se transcribe en español;
imagen y sticker pasan por visión; video, documento u otro tipo se convierten
en una indicación controlada para pedir una imagen, audio o referencia escrita.
Solo se procesa el primer adjunto de cada ráfaga por ahora.

Visión devuelve una clasificación interna (`captura_red_social`, `foto_calle`,
`aviso_inmobiliario`, `otra` o `no_legible`) y referencias visibles. Una captura
sin referencia y una foto de calle sin dirección disparan las preguntas fijas
definidas en `system-prompt.md`; ningún dato de la imagen confirma inventario.

## 3. Workflow web

Recibe `session_id`, `nombre` y `mensaje` desde el probador del panel. Es
sincrónico, sin Zernio ni buffer de proveedor. Debe usar el mismo contrato del
agente, pero su JSON versionado se genera por una ruta distinta y hoy requiere
regeneración y prueba de paridad antes de considerarlo equivalente al flujo
WhatsApp.

No existe un widget de Sofía en `lamelas-web`; los formularios públicos crean
leads directamente en el CRM.

## 4. Tools

Todas son HTTP Request Tools autenticadas con una key del backend:

- `buscar_propiedades` → `GET /v1/agent/properties`;
- `identificar_propiedad` → `GET /v1/agent/properties/identify`;
- `ver_propiedad` → `GET /v1/agent/properties/:idOrSlug`;
- `derivar_a_vendedor` →
  `POST /v1/agent/conversations/:id/handoff`.

El modelo no decide el vendedor. La tool de handoff solo envía motivo y resumen;
el backend ejecuta la transacción y devuelve el resultado.

Los parámetros opcionales usan defaults vacíos de `$fromAI` y el backend
descarta `""` antes de Zod. El resumen debe serializarse como objeto completo,
no interpolarse como string.

## 5. Contexto y resumen

`GET /context` devuelve perfil, catálogo, resumen y mensajes recientes. Esto
reemplaza la memoria volátil de n8n y sobrevive a reinicios.

El resumen periódico usa un prompt separado y un schema estricto. Se genera al
inicio y después de diez mensajes desde el último resumen. El guard final de
`summary-tools.mjs` elimina nulls, deduplica y limita todos los arrays y textos
antes de llamar `PUT /v1/agent/conversations/:id/resumen`.

## 6. Salida WhatsApp

El texto del agente se separa por `|||` en mensajes cortos. Las salidas deben
mantener orden y ritmo. El workflow registra cada salida como
`rol = agente_ia`.

Zernio vuelve a enviar `message.sent` al backend. `cloud_api` se audita como
automatización; `whatsapp_business_app` registra mensaje de vendedor, toma y
silencio del bot.

## 7. Workflow de vencidos

```text
Schedule Trigger
  → POST /v1/agent/handoffs/vencidos
  → recorrer resultados
  → notificar_vendedor (actualmente noOp)
```

El backend calcula minutos hábiles, cierra intentos vencidos, elige al siguiente
y envía el email de reasignación. El nodo adicional de n8n no manda actualmente
plantilla ni aviso a supervisor.

## 8. Credenciales

- Backend: Header Auth `X-Api-Key`, con `agent:read` y `agent:write`.
- Zernio: media y envío WhatsApp.
- OpenAI: conversación, resumen, audio e imagen.

No se versionan valores secretos. Después de importar un JSON, las credenciales
se asignan en la instancia de n8n.

## 9. Fuentes y regeneración

- `sync-zernio-workflow.mjs` actualiza de forma estructurada el JSON Zernio.
- `build-n8n.mjs` genera Kapso legado, web y vencidos; no genera Zernio.
- `verificar-n8n.mjs` valida invariantes estructurales.
- Los tests `*.test.mjs` cubren helpers y sincronización local, no la respuesta
  real del modelo ni una ejecución contra n8n.

La guía operativa completa está en `importar-en-n8n.md`.
