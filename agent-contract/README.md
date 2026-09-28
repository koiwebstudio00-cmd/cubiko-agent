# `agent-contract/` — el contrato del agente

Acá vive lo que define **cómo se comporta** el agente de IA de Lamelas & Chaumont: el prompt, los schemas de las tools y el schema del resumen estructurado.

Está versionado en git y **fuera de n8n** a propósito. Hoy n8n ejecuta el modelo y el módulo `agent` de `back-lamelas` conserva el estado y la lógica transaccional. Si el prompt vive solo adentro del workflow, las implementaciones se separan en silencio; con el contrato acá afuera, los artefactos pueden sincronizarse y revisarse por diff.

**Cambiar cualquier archivo de esta carpeta = commit + correr las evaluaciones.** No se toca el prompt en caliente desde la UI de n8n.

## Los archivos

| Archivo | Qué es | Quién lo consume |
|---|---|---|
| `system-prompt.md` | El prompt de la conversación. Se pega desde `# Rol` hasta el final en el *System Message* del nodo `AI Agent`. | n8n (Fase A) · módulo `agent` (Fase B) |
| `tools.json` | Las cuatro tools: buscar, identificar, ver detalle y derivar. | Fuente de parámetros HTTP para n8n y contrato de API |
| `search-tools.mjs` | Generación común de filtros, extracción defensiva de imagen e instrucciones de memoria. | `build-n8n.mjs` y `sync-zernio-workflow.mjs` |
| `summary-tools.mjs` | Normalización, deduplicación y límites defensivos del resumen antes de guardarlo. | `build-n8n.mjs` y `sync-zernio-workflow.mjs` |
| `resumen.schema.json` | JSON Schema estricto del resumen estructurado. | Llamada de structured outputs · espejo del `resumenSchema` de Zod del backend |
| `prompt-resumen.md` | El prompt de la llamada aparte que genera el resumen. | n8n (nodo de resumen) |
| `build-n8n.mjs` | Genera Kapso legado, web y vencidos; **no** genera Zernio. | `node build-n8n.mjs` |
| `sync-zernio-workflow.mjs` | Aplica de forma estructurada la identidad Zernio y el control previo al envío sobre el workflow Zernio. | `node sync-zernio-workflow.mjs` |
| `verificar-n8n.mjs` | Chequeos estructurales de los workflows generados. | `node verificar-n8n.mjs` |
| `zernio-handoff.mjs` | Preparación del aviso de derivación y control de envío de Zernio. | `sync-zernio-workflow.mjs` |
| `zernio-handoff.test.mjs` | Pruebas locales del aviso y del silencio ante intervención humana. | `node --test zernio-handoff.test.mjs` |

Los JSON de `../n8n/` son **derivados**: se regeneran, no se editan. La guía de import está en `../docs/importar-en-n8n.md`.

Para las reglas de derivación acordadas el 30/08/2026 y su aplicación manual al workflow Zernio activo, ver [aplicar-derivaciones-sofia-2026-08-30.md](../docs/aplicar-derivaciones-sofia-2026-08-30.md). `sync-zernio-workflow.mjs` sincroniza también el prompt y la herramienta de handoff de Zernio. No usar el generador de Kapso como reemplazo de ese workflow.

## Modelo

**`gpt-4.1-mini` (no-razonador).** El default está en `MODELO` de `build-n8n.mjs`.

La elección la fuerza n8n: su nodo *OpenAI Chat Model* habla por `/v1/chat/completions` y el modelo elegido debe aceptar function tools por esa vía. Como el agente usa cuatro tools (`buscar_propiedades`, `identificar_propiedad`, `ver_propiedad` y `derivar_a_vendedor`), un cambio de modelo se valida en n8n antes de promoverlo.

Recomendación para arrancar:

| Llamada | Modelo | Por qué |
|---|---|---|
| Conversación (nodo `AI Agent`) | **gpt-4.1-mini** | Soporta las cuatro function tools por chat/completions, sigue bien las instrucciones y mantiene bajo el costo. Si el criterio de derivación falla o el estilo se va a formal, se puede evaluar `gpt-4.1` con pruebas antes de cambiar el workflow. |
| Resumen estructurado | **gpt-4.1-mini** | Extracción mecánica contra un schema estricto: el nivel alto no compra nada. |

Con el volumen de Lamelas (~10 consultas por día, conversaciones de 10–15 mensajes) el costo es de centavos por conversación en cualquiera de estos niveles.

> Si algún día se quiere usar un modelo de razonamiento (mejor criterio de derivación), hay que salir del nodo estándar de n8n y pegarle a `/v1/responses` a mano (HTTP + loop de tools propio). No vale la pena para este caso.

## Cómo se cablea en n8n

**Credencial**, una sola, tipo *Header Auth*: `X-Api-Key: ilk_…` con los scopes `agent:read` + `agent:write`. Se crea desde el panel en **Configuración → Nueva key**. La key del sitio público (`export:read`) da 403 contra `/v1/agent/*`, a propósito.

**`buscar_propiedades`** es un `HTTP Request Tool`: método GET, URL `{{BASE}}/v1/agent/properties`, autenticación *Generic → Header Auth*. Cada parámetro de `tools.json` se carga como query param con `$fromAI()`, usando la `description` del schema como descripción del parámetro. **No cargues `estado` ni `page`**: están en `no_expuesto_al_modelo` por una razón.

**`identificar_propiedad`** es un `HTTP Request Tool`: GET a `{{BASE}}/v1/agent/properties/identify`, con `referencia` obligatoria como query param. No interpola direcciones en el path. Devuelve coincidencia confirmada, ambigua o no identificada; no abre redes sociales.

**`ver_propiedad`** mantiene GET a `{{BASE}}/v1/agent/properties/{idOrSlug}`, para recuperar una unidad por identificador conocido.

Para actualizar el flujo Zernio de producción, usar `sync-zernio-workflow.mjs`,
no regenerar/importar el legado Kapso. Guía gradual: `docs/aplicar-busquedas-sofia-2026-08-30.md`.

Etapa 2 (prompt v1.4, 2026-08-31): `docs/etapa-2-conversacion-sofia-2026-08-31.md`.
Detalla los cuatro campos de nodos a actualizar y casos de aceptación con un
contacto controlado. Los tests locales verifican contrato/sincronización, no respuestas del modelo.

**`derivar_a_vendedor`** es otro `HTTP Request Tool`: POST a `{{BASE}}/v1/agent/conversations/{{ $json.conversation.id }}/handoff`. Ojo que `conversation_id` va en la URL como expresión, **no** como parámetro del modelo: n8n ya lo tiene del primer nodo del flujo. Del body, `motivo` y `resumen` sí van con `$fromAI()`.

A diferencia de `giacosa`, el handoff **no** es un `toolWorkflow`: es una llamada HTTP común, porque el reparto entre asesores necesita una transacción con `FOR UPDATE SKIP LOCKED` que en n8n no se puede hacer bien.

El resto del flujo (buffer Zernio en Postgres, apertura de conversación, registro de mensajes, contexto, control previo al envío y partición de la respuesta) está en `../docs/el-agente-en-n8n.md`.

## Dos cosas que rompen si no se atienden

1. **La salida del resumen no es confiable por sí sola.** El nodo `limpiar_nulls` usa `summary-tools.mjs` para quitar nulls, deduplicar, recortar textos y respetar los máximos del backend antes del `PUT`. Esto evita que una salida con más de 20 detalles invalide el resumen completo.

2. **El separador de mensajes.** El prompt hace que el modelo devuelva sus mensajes separados por una línea con `|||`. El nodo `partir_respuesta` corta por ahí, tira los vacíos y manda cada pedazo con un delay de 1 a 3 segundos. Si cambiás el separador en el prompt, cambialo también en el Code node.

## Qué falta

- **Dataset de evaluación.** Los casos están enumerados en `../docs/prompt-y-calificacion.md` §7: lead frío, caliente, enojado, pregunta si es un bot, pide una propiedad que no existe, audio, ráfaga de mensajes. Van como `evals.jsonl` acá mismo, corridos con los nodos `Evaluation` de n8n (el patrón ya está en `giacosa`).
- **El nombre "Sofi" está sin confirmar con el cliente.** Aparece en `system-prompt.md`; cambiarlo es un find & replace.
- **Zonas y barrios.** La lista del bloque *Vocabulario de acá* se armó de memoria. Conviene contrastarla con las zonas que de verdad tiene cargadas el inventario (`GET /v1/export/ciudades`) antes del piloto.

## Discrepancias con los docs viejos, ya resueltas acá

- `prompt-y-calificacion.md` §5 lista un `motivo: "molestia"` que **no existe** en la API. El enum real es `visita | reserva | tasacion | pedido_humano | fuera_de_alcance`; un lead molesto se deriva como `pedido_humano`.
- El mismo doc le pasa un `lead_id` a `derivar_a_vendedor`. En la API real el identificador es el `conversation_id` y va en la URL.
- Los planes iniciales hablaban de 15 minutos; el contrato actual y el código usan **60 minutos hábiles** (`HANDOFF_TIMEOUT_MIN`).
