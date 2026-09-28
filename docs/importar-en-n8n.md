# Importar y mantener los workflows de n8n

**Última revisión contra código:** 2026-09-13

Esta guía distingue el flujo actual de WhatsApp de los artefactos generados. No
se debe reemplazar el workflow Zernio con el workflow Kapso legado.

## Inventario y fuente de cada workflow

| Archivo | Uso | Fuente de actualización |
|---|---|---|
| `n8n/lamelas-agente-zernio.json` | WhatsApp actual | JSON base + `agent-contract/sync-zernio-workflow.mjs` |
| `n8n/lamelas-agente-web.json` | Probador web del panel | `agent-contract/build-n8n.mjs` |
| `n8n/lamelas-agente-vencidos.json` | Cron de handoffs vencidos | `agent-contract/build-n8n.mjs` |
| `n8n/lamelas-agente.json` | Kapso legado | `agent-contract/build-n8n.mjs` |

El contrato compartido vive en `agent-contract/`: `system-prompt.md`,
`tools.json`, `resumen.schema.json` y `prompt-resumen.md`. Los cambios de
conducta deben empezar ahí, quedar versionados y pasar las pruebas locales.

## Comandos de sincronización

Desde la raíz de `lamelas-agent`:

```bash
# Actualiza de forma estructurada el JSON Zernio existente.
node agent-contract/sync-zernio-workflow.mjs

# Regenera Kapso legado, web y vencidos. No genera Zernio.
node agent-contract/build-n8n.mjs

# Verifica la estructura de los artefactos.
node agent-contract/verificar-n8n.mjs

# Pruebas puras del contrato, búsqueda y handoff Zernio.
node --test agent-contract/*.test.mjs
```

Antes de ejecutar `build-n8n.mjs`, revisar el diff: escribe tres archivos y
puede revelar diferencias pendientes entre web y Zernio. No importar un JSON
solo porque fue regenerado; primero debe verificarse el recorrido completo.

## Credenciales necesarias

Las credenciales de n8n no viajan en el JSON exportado. Después de importar hay
que asignarlas a los nodos correspondientes:

| Credencial | Uso |
|---|---|
| Backend Lamelas, Header Auth `X-Api-Key` | Todos los endpoints `/v1/agent/*`; la key requiere `agent:read` y `agent:write` |
| Zernio | Descarga de media y envío de mensajes del workflow WhatsApp |
| OpenAI | Agente principal, resumen, transcripción y análisis de imagen |

La key del sitio público con alcance `export:read` no sirve para el agente. La
key del backend se crea en el panel y queda ligada a un tenant.

El modelo versionado es `gpt-4.1-mini`. Si se cambia desde la UI, debe conservar
soporte de function tools en el endpoint que usa el nodo de n8n y verificarse con
una conversación real; el contrato depende de cuatro tools.

## Flujo Zernio actual

Zernio entrega los eventos al backend, no directamente al webhook del workflow.
`POST /webhooks/zernio` verifica la firma sobre el body crudo, deduplica por id y
encola el evento. El worker agrupa `message.received` durante
`ZERNIO_BUFFER_MS` y llama la URL configurada en `N8N_WHATSAPP_WEBHOOK_URL`.

El workflow recibe un lote normalizado con identidad de cuenta, conversación y
contacto; abre la conversación en el backend, registra la entrada, ejecuta el
agente y vuelve a consultar el estado antes de enviar. Esa última comprobación
evita que Sofía responda después de una derivación o de una intervención humana.

La salida se envía por la API de Zernio. Los mensajes se parten con el separador
`|||` y deben conservar el orden. `message.sent` vuelve a entrar por el webhook:
solo `source = whatsapp_business_app` marca toma humana; `cloud_api` se considera
salida automática.

No editar a mano en n8n el prompt o las descripciones de tools y luego asumir que
el repositorio quedó actualizado. Exportar el workflow, incorporar el cambio al
JSON y, cuando corresponda, expresarlo en el script de sincronización.

## Flujo web del panel

El panel llama el webhook `lamelas-chat` mediante la acción de servidor que usa
`AGENT_CHAT_WEBHOOK_URL`. El request contiene `session_id`, `nombre` y
`mensaje`; la respuesta es sincrónica.

Este flujo es un probador interno, no un widget del sitio público. Usa el mismo
backend y contrato del agente, pero su artefacto versionado puede quedar detrás
del generador. Antes de importarlo:

1. regenerar con `build-n8n.mjs`;
2. ejecutar `verificar-n8n.mjs` y los tests;
3. confirmar que aparecen las cuatro tools, incluida
   `identificar_propiedad`;
4. probar apertura, búsqueda, detalle, derivación y silencio posterior al
   handoff;
5. confirmar que la ejecución devuelve el formato que espera la acción del
   panel.

## Workflow de vencidos

Debe ejecutarse aproximadamente cada cinco minutos y llamar
`POST /v1/agent/handoffs/vencidos`. El cálculo de minutos hábiles y la elección
del siguiente vendedor pertenecen al backend.

El nodo `notificar_vendedor` versionado es actualmente un `noOp`. El backend
manda email cuando crea la nueva asignación, pero el workflow no agrega una
notificación adicional ni escalamiento. Mantener esto visible al probar: una
ejecución exitosa del cron no demuestra que exista aviso por WhatsApp o a un
supervisor.

## Orden de importación y prueba

1. Mantener los workflows desactivados durante la importación.
2. Asignar credenciales y revisar las URLs de backend y proveedor.
3. Probar primero el workflow web con una sesión `prueba-*`.
4. Verificar en el panel que se registraron los mensajes y que las propiedades
   citadas provinieron de una tool.
5. Pedir una visita y comprobar lead asignado, conversación
   `esperando_humano`, handoff pendiente, nota y email.
6. Tomar la consulta desde el panel y confirmar conversación `humano` y bot en
   silencio.
7. Probar Zernio con un contacto controlado: texto, ráfaga, audio, imagen,
   derivación y respuesta desde WhatsApp Business App.
8. Activar y probar el cron con un handoff de ensayo y una ventana de timeout
   controlada.
9. Recién entonces activar los workflows que correspondan al entorno.

## Comprobaciones importantes

- Los parámetros opcionales de las tools usan defaults vacíos en `$fromAI`; el
  backend elimina `""` antes de validar. Si cambia un lado, revisar el otro.
- `resumen` debe serializarse como objeto JSON. Interpolarlo dentro de un string
  produce `"[object Object]"` y el handoff falla.
- Las referencias cruzadas usan `.first()` cuando no hay `pairedItem`; volver a
  `.item` puede dejar ejecuciones trabadas.
- El parser del resumen limpia `null` antes del `PUT`, porque el schema estricto
  y el schema Zod no aceptan exactamente la misma representación de campos
  desconocidos.
- Los JSON no contienen secretos válidos. No versionar API keys, tokens de
  proveedor ni credenciales exportadas.

## Fuera del flujo actual

Kapso, su sandbox, su buffering y su webhook pertenecen al artefacto legado
`lamelas-agente.json`. Se conservan para referencia y rollback, pero no describen
la integración WhatsApp vigente. Instagram y Messenger todavía no tienen
workflows ni webhook entrante implementados.
