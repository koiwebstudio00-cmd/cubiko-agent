#!/usr/bin/env node
// Genera los workflows de n8n a partir del contrato de esta misma carpeta.
//
// Por qué un generador y no tres JSON escritos a mano: el system prompt vive en
// `system-prompt.md` y el workflow lo necesita adentro, embebido. Copiarlo a
// mano garantiza que en el tercer cambio de prompt las dos copias digan cosas
// distintas y nadie se entere. Acá el JSON es un artefacto derivado: se
// regenera y se reimporta.
//
//   node build-n8n.mjs            → escribe en ../n8n/
//   node build-n8n.mjs --stdout   → imprime el workflow principal
//
// Después del import hay que asignar las credenciales a mano en la UI: la API
// de n8n no las expone ni las acepta, así que ningún generador puede ponerlas.

import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { queryToolParameters, IMAGE_PROMPT, IMAGE_EXPRESSION, SEARCH_MEMORY_RULES } from "./search-tools.mjs";
import { SUMMARY_NORMALIZER_CODE } from "./summary-tools.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));
const SALIDA = join(AQUI, "..", "n8n");
const TOOL_CONTRACTS = JSON.parse(readFileSync(join(AQUI, "tools.json"), "utf8")).tools;
const HANDOFF_TOOL = TOOL_CONTRACTS.find((tool) => tool.name === "derivar_a_vendedor");

const API = "https://api.inmobiliarialyc.com.ar";
const SITIO = "https://inmobiliarialyc.com.ar";

// Kapso expone la API de Meta tal cual, cambiando host y autenticación: el
// cuerpo de un envío es idéntico al de Cloud API. Volver a Meta directo, si
// algún día conviene, es cambiar estas dos constantes y el nodo de entrada.
const KAPSO = "https://api.kapso.ai/meta/whatsapp/v24.0";
const KAPSO_PHONE_ID = "597907523413541";

// El path del webhook lleva un token largo adentro. No reemplaza a la firma
// HMAC (ver docs/importar-en-n8n.md), pero evita que la URL quede adivinable
// mientras la verificación de firma no esté cableada.
const WEBHOOK_PATH = "kapso-lamelas-350378c53fd830afba162a45e54c0fefd1e4830cc21bcf55";

// El modelo se elige en el nodo; este es el default que documenta el README.
// gpt-4.1-mini: modelo NO-razonador. Es a propósito: el nodo OpenAI de n8n solo
// habla por /v1/chat/completions, y ahí los modelos de razonamiento (como el
// anterior gpt-5.6-luna) no admiten function tools salvo con reasoning_effort
// "none", que n8n no deja setear. El agente usa tools (buscar_propiedades,
// derivar_a_vendedor), así que necesita un modelo sin razonamiento. Para un
// calificador conversacional además conviene: menos latencia y menos costo.
const MODELO = "gpt-4.1-mini";

// La ventana de agrupado de ráfagas ya NO se configura acá: la maneja Kapso
// del lado de ellos, al dar de alta el webhook (buffer_window_seconds). El
// valor acordado es 12 s — más que los 10 de giacosa, porque en una
// inmobiliaria la gente manda audios largos. Queda anotado como referencia.
const VENTANA_BUFFER_KAPSO_SEG = 12;

// ── El system prompt sale del contrato, no de acá ────────────────────────────

function systemMessage() {
  const md = readFileSync(join(AQUI, "system-prompt.md"), "utf8");
  // Al principio del archivo hay documentación que menciona "# Rol" dentro de
  // una frase; el prompt de verdad arranca en el encabezado, a principio de
  // línea. Por eso la regex y no un indexOf.
  const m = md.match(/^# Rol$/m);
  if (!m) throw new Error("system-prompt.md no tiene un encabezado '# Rol'");
  const cuerpo = md.slice(m.index).trim();

  const sinResolver = cuerpo.match(/\{\{(?!\s)[A-Z_]+\}\}/g) ?? [];
  const conocidos = new Set(["{{FECHA_HORA}}", "{{NOMBRE_LEAD}}"]);
  for (const p of sinResolver) {
    if (!conocidos.has(p)) throw new Error(`Placeholder desconocido en el prompt: ${p}`);
  }

  // El campo es una expresión de n8n: arranca con "=" y los {{ }} se evalúan.
  return (
    "=" +
    cuerpo
      .replaceAll("{{FECHA_HORA}}", "{{ $('fecha_hora').first().json.FECHA_HORA }}")
      .replaceAll("{{NOMBRE_LEAD}}", "{{ $('abrir_conversacion').first().json.lead.nombre }}")
  );
}

// ── Helpers ──────────────────────────────────────────────────────────────────

let n = 0;
const nodo = (name, type, typeVersion, parameters, x, y, extra = {}) => ({
  id: `lam-${String(++n).padStart(3, "0")}`,
  name,
  type,
  typeVersion,
  position: [x, y],
  parameters,
  ...extra
});

const http = (name, method, url, x, y, { body, qs } = {}) =>
  nodo(
    name,
    "n8n-nodes-base.httpRequest",
    4.2,
    {
      method,
      url,
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      ...(qs ? { sendQuery: true, queryParameters: { parameters: qs } } : {}),
      ...(body ? { sendBody: true, specifyBody: "json", jsonBody: body } : {}),
      options: {}
    },
    x,
    y
  );

// Igual que `http`, pero contra Kapso. La credencial es OTRA: mismo tipo de
// nodo, distinta key. Ojo con esto — ver la advertencia de la guía de import.
const httpKapso = (name, method, url, x, y, { body, options } = {}) =>
  nodo(
    name,
    "n8n-nodes-base.httpRequest",
    4.2,
    {
      method,
      url,
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      ...(body ? { sendBody: true, specifyBody: "json", jsonBody: body } : {}),
      options: options ?? {}
    },
    x,
    y
  );

const set = (name, asignaciones, x, y) =>
  nodo(
    name,
    "n8n-nodes-base.set",
    3.4,
    {
      assignments: {
        assignments: asignaciones.map(([nombre, value, type = "string"], i) => ({
          id: `${name}-${i}`,
          name: nombre,
          value,
          type
        }))
      },
      options: {}
    },
    x,
    y
  );

const code = (name, jsCode, x, y) =>
  nodo(name, "n8n-nodes-base.code", 2, { jsCode }, x, y);

const noOp = (name, x, y) => nodo(name, "n8n-nodes-base.noOp", 1, {}, x, y);

const si = (name, izq, op, der, x, y, tipo = "boolean") =>
  nodo(
    name,
    "n8n-nodes-base.if",
    2.2,
    {
      conditions: {
        options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 },
        conditions: [
          {
            id: `${name}-c0`,
            leftValue: izq,
            rightValue: der,
            operator: { type: tipo, operation: op, ...(op === "true" || op === "exists" ? { singleValue: true } : {}) }
          }
        ],
        combinator: "and"
      },
      options: {}
    },
    x,
    y
  );

// ── Nodos compartidos por los dos canales ────────────────────────────────────

const FECHA_HORA_JS = `// Fecha y hora en Tucumán, para que el agente sepa cuándo está hablando.
const ahora = new Date();
const TZ = 'America/Argentina/Tucuman';
const f = (opts) => new Intl.DateTimeFormat('es-AR', { timeZone: TZ, ...opts }).format(ahora);

return {
  FECHA_HORA: f({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    + ', ' + f({ hour: '2-digit', minute: '2-digit', hour12: false }),
  DIA_SEMANA: f({ weekday: 'long' }),
  timestamp_actual: ahora.toISOString()
};`;

const NORMALIZAR_JS = `// Aplana el webhook de Kapso a los campos que usa el resto del flujo.
//
// Kapso bufferea por conversación del lado de ellos (ventana configurable en el
// webhook), así que acá NO hace falta el buffer de Redis: la ráfaga ya llega
// agrupada. Con buffering activado el payload viene SIEMPRE en formato batch,
// incluso para un solo mensaje — pero si el webhook falla tres veces seguidas
// Kapso vuelve a entrega individual, así que hay que aguantar las dos formas.
// Ojo: se lee el nodo Webhook por nombre, NO $json. Entre el webhook y este
// nodo corre 'fecha_hora', que reemplaza $json por sus propios campos; si
// leyéramos $json acá tomaríamos la fecha en vez del payload de Kapso.
const wh = $('Webhook Kapso').first().json;
const body = wh.body ?? wh;
const eventos = Array.isArray(body.data) ? body.data : [body];

const mensajes = eventos.map((e) => e.message ?? e).filter(Boolean);
const conversacion = eventos[0]?.conversation ?? {};
const primero = mensajes[0] ?? {};

const textos = mensajes
  .filter((m) => m.type === 'text')
  .map((m) => m.text?.body)
  .filter(Boolean);

const media = mensajes
  .filter((m) => m.type === 'audio' || m.type === 'image')
  .map((m) => ({ id: m[m.type]?.id, tipo: m.type }))
  .filter((m) => m.id);

const telefono = primero.from ?? conversacion.phone_number ?? '';
if (!telefono) throw new Error('El webhook de Kapso llegó sin teléfono: ' + JSON.stringify(body).slice(0, 300));

return [{
  json: {
    canal: 'whatsapp',
    contact_id: telefono,
    sender: telefono,
    username: conversacion.kapso?.contact_name ?? '',
    type: media.length ? media[0].tipo : 'text',
    wa_message_id: primero.id ?? '',
    concat_message: textos.join('\\n'),
    media_id: media[0]?.id ?? '',
    media_tipo: media[0]?.tipo ?? '',
    // Si mandaron dos audios en la misma ráfaga, se procesa el primero.
    // Queda registrado acá para poder detectarlo en los logs.
    media_total: media.length
  }
}];`;

const PARTIR_JS = `// El prompt hace que el modelo separe sus mensajes con una línea "|||".
// Si cambiás el separador en system-prompt.md, cambialo acá también.
const SEP = '|||';

const salida = String($json.output ?? '').split(SEP)
  .map((t) => t.trim())
  .filter((t) => t.length > 0)
  .slice(0, 3);   // el prompt pide 1 a 3; si el modelo se pasa, cortamos

// Un modelo que no usó el separador igual tiene que poder contestar.
if (salida.length === 0) salida.push(String($json.output ?? '').trim() || '...');

return salida.map((texto, i) => ({ json: { texto, indice: i } }));`;

// ── Tools del agente ─────────────────────────────────────────────────────────

// `expr` es el {{ … }} pelado, para poder incrustarlo dentro de un JSON más
// grande; `campo` es la versión completa que va como valor de un parámetro.
//
// `def`: valor por defecto. En n8n, un `$fromAI` SIN default hace que el
// parámetro sea OBLIGATORIO en el schema que ve el AI Agent; si el modelo lo
// omite, la ejecución tira "Received tool input did not match expected schema".
// Todos los filtros de búsqueda son opcionales, así que van con default. Ojo:
// n8n igual manda los query params vacíos (no los omite), por eso el endpoint
// de búsqueda del backend descarta los `""` antes de validar.
const fromAI = (nombre, desc, tipo = "string", def) => {
  const defParte = def === undefined ? "" : `, ${JSON.stringify(def)}`;
  // `call` es la llamada pelada `$fromAI(...)`, para incrustar dentro de una
  // expresión JS más grande (p. ej. un JSON.stringify). `expr` la envuelve en
  // `{{ }}` y `campo` le agrega el `=` para usarla como valor de un parámetro.
  const call = `$fromAI('${nombre}', \`${desc}\`, '${tipo}'${defParte})`;
  const expr = `{{ ${call} }}`;
  return { call, expr, campo: "=" + expr };
};

function tools(x, y) {
  const buscar = nodo(
    "buscar_propiedades",
    "n8n-nodes-base.httpRequestTool",
    4.3,
    queryToolParameters(TOOL_CONTRACTS.find((tool) => tool.name === "buscar_propiedades"), API),
    x,
    y
  );

  // `estado` y `page` NO se exponen a propósito: el endpoint ya filtra
  // disponibles, y paginar no le sirve al modelo (la salida es afinar filtros).

  // Detalle por slug/id: el modelo llena `idOrSlug` (obligatorio, sin default)
  // y n8n lo interpola en el path de la URL.
  const verPropiedad = nodo(
    "ver_propiedad",
    "n8n-nodes-base.httpRequestTool",
    4.3,
    {
      toolDescription: TOOL_CONTRACTS.find((tool) => tool.name === "ver_propiedad").description,
      url: `=${API}/v1/agent/properties/${fromAI("idOrSlug", "El slug (preferido) o el id de la propiedad, tal como vino en el campo slug o id de un resultado anterior de buscar_propiedades", "string").expr}`,
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      options: {}
    },
    x,
    y + 180
  );

  const derivar = nodo(
    "derivar_a_vendedor",
    "n8n-nodes-base.httpRequestTool",
    4.3,
    {
      toolDescription: HANDOFF_TOOL.description,
      method: "POST",
      // El id de la conversación lo pone n8n, no el modelo: ya lo tiene del
      // primer nodo del flujo y no hay razón para que el modelo lo adivine.
      url: `=${API}/v1/agent/conversations/{{ $('abrir_conversacion').first().json.conversation.id }}/handoff`,
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      sendBody: true,
      specifyBody: "json",
      // El cuerpo es UNA sola expresión que hace JSON.stringify de un objeto: así
      // `resumen` (que viene como objeto del $fromAI 'json') se serializa bien.
      // Antes se incrustaba el objeto dentro de un string y n8n lo convertía a
      // "[object Object]" → JSON inválido y la derivación nunca llegaba.
      jsonBody:
        "={{ JSON.stringify({ motivo: " +
        fromAI(
          "motivo",
          HANDOFF_TOOL.parameters.properties.motivo.description
        ).call +
        ", resumen: " +
        fromAI(
          "resumen",
          "Objeto con todo lo que averiguaste: nombre, operacion (comprar/alquilar/vender/tasar/consulta), propiedades_interes, presupuesto, forma_de_pago, urgencia, detalles_importantes, estado_conversacion, proximo_paso_sugerido, temperatura y perfil (tipo_propiedad, ciudad, zonas, presupuesto_min, presupuesto_max, moneda, dormitorios_min, property_id). Lo que no sepas, omitilo.",
          "json",
          {}
        ).call +
        " }) }}",
      options: {}
    },
    x,
    y + 360
  );

  const identificar = nodo("identificar_propiedad", "n8n-nodes-base.httpRequestTool", 4.3,
    queryToolParameters(TOOL_CONTRACTS.find((tool) => tool.name === "identificar_propiedad"), API), x + 220, y + 180);
  return [buscar, verPropiedad, derivar, identificar];
}

const FIN_ENVIO_JS = `// Vuelve a UN solo item después de 'Send message' (que corrió uno por pedazo de
// la respuesta partida) y arma la lista de mensajes salientes desde los pedazos
// reales. Registrar acá y no en cada pedazo evita el bug de guardar el primer
// mensaje repetido y perder los demás (\$json después del Send es la respuesta
// de Kapso, sin .texto). También hace que el resumen corra una vez por turno.
const pedazos = $('partir_respuesta').all().map((i) => i.json.texto).filter(Boolean);
const tokens = $('Sofi').first().json.intermediateSteps?.[0]?.action?.messageLog?.[0]?.kwargs?.response_metadata?.tokenUsage?.totalTokens ?? null;
return [{ json: {
  mensajes: pedazos.map((texto, idx) => ({
    rol: 'agente_ia',
    tipo: 'texto',
    contenido: texto,
    meta: idx === 0 ? { tokens } : {}
  }))
} }];`;

// ── Workflow principal: WhatsApp ─────────────────────────────────────────────

function workflowWhatsapp() {
  n = 0;
  const nodes = [];
  const push = (...ns) => (nodes.push(...ns), ns[0]);

  // Entrada: Kapso manda un payload propio (no el de Meta), así que el trigger
  // es un Webhook común y no el nodo nativo de WhatsApp.
  push(
    nodo(
      "Webhook Kapso",
      "n8n-nodes-base.webhook",
      2.1,
      // Sin rawBody: así n8n parsea el JSON de Kapso a $json.body. Se reactiva
      // (options.rawBody) cuando se cablee la verificación de la firma HMAC,
      // que necesita el cuerpo crudo byte a byte.
      { httpMethod: "POST", path: WEBHOOK_PATH, options: {} },
      -600,
      0
    )
  );
  push(code("fecha_hora", FECHA_HORA_JS, -400, 0));
  push(code("normalizar", NORMALIZAR_JS, -200, 0));

  // Audio e imagen. El texto sigue derecho.
  push(
    si("tiene_media?", "={{ $json.media_id }}", "notEmpty", "", 0, 0, "string")
  );
  push(
    httpKapso("url_media", "GET", `=${KAPSO}/{{ $('normalizar').first().json.media_id }}`, 200, 120)
  );
  push(
    nodo(
      "descargar_media",
      "n8n-nodes-base.httpRequest",
      4.2,
      {
        url: "={{ $json.url }}",
        authentication: "genericCredentialType",
        genericAuthType: "httpHeaderAuth",
        options: { response: { response: { responseFormat: "file" } } }
      },
      400,
      120
    )
  );
  push(
    si("es_audio?", "={{ $('normalizar').first().json.media_tipo }}", "equals", "audio", 600, 120, "string")
  );
  push(
    nodo(
      "transcribir",
      "@n8n/n8n-nodes-langchain.openAi",
      1.8,
      { resource: "audio", operation: "transcribe", options: { language: "es" } },
      800,
      40
    )
  );
  push(set("msg_audio", [["texto_media", "={{ $json.text }}"]], 1000, 40));
  push(
    nodo(
      "analizar_imagen",
      "@n8n/n8n-nodes-langchain.openAi",
      2.1,
      {
        resource: "image",
        operation: "analyze",
        modelId: { __rl: true, mode: "list", value: MODELO },
        text: IMAGE_PROMPT,
        inputType: "base64",
        options: {}
      },
      800,
      200
    )
  );
  push(set("msg_imagen", [["texto_media", IMAGE_EXPRESSION]], 1000, 200));

  // Las dos ramas convergen acá. Sin media, `texto_media` no existe y queda
  // solamente el texto que ya venía agrupado por el buffer de Kapso.
  push(
    set(
      "unir_mensajes",
      [
        [
          "concat_message",
          "={{ [$('normalizar').first().json.concat_message, $json.texto_media].filter(Boolean).join('\\n') }}"
        ]
      ],
      1240,
      0
    )
  );

  // Backend
  push(
    http(
      "abrir_conversacion",
      "POST",
      `${API}/v1/agent/conversations`,
      2440,
      0,
      {
        body:
          '={{ JSON.stringify({ canal: "whatsapp", canal_ref: $(\'normalizar\').first().json.contact_id, nombre: $(\'normalizar\').first().json.username }) }}'
      }
    )
  );
  push(
    http("registrar_entrante", "POST", `=${API}/v1/agent/conversations/{{ $json.conversation.id }}/messages`, 2640, 0, {
      body:
        '={{ JSON.stringify({ mensajes: [{ rol: "lead", tipo: $(\'normalizar\').first().json.type === "text" ? "texto" : ($(\'normalizar\').first().json.type === "audio" ? "audio" : "imagen"), contenido: $(\'unir_mensajes\').first().json.concat_message, meta: { wa_message_id: $(\'normalizar\').first().json.wa_message_id } }] }) }}'
    })
  );
  push(
    si(
      "bot_activo?",
      "={{ $('abrir_conversacion').first().json.conversation.bot_activo }}",
      "true",
      "",
      2840,
      0
    )
  );
  push(noOp("fin_bot_mudo", 3040, 180));
  push(
    http(
      "contexto",
      "GET",
      `=${API}/v1/agent/conversations/{{ $('abrir_conversacion').first().json.conversation.id }}/context`,
      3040,
      -60,
      { qs: [{ name: "k", value: "20" }] }
    )
  );

  // El agente
  push(
    nodo(
      "Sofi",
      "@n8n/n8n-nodes-langchain.agent",
      2.2,
      {
        promptType: "define",
        text:
          "={{ $('unir_mensajes').first().json.concat_message }}\n\n---\nHistorial reciente y resumen de lo que ya sabés:\n{{ JSON.stringify($json) }}",
        options: { returnIntermediateSteps: true, systemMessage: systemMessage() }
      },
      3280,
      -60
    )
  );
  push(
    nodo(
      "OpenAI Chat Model",
      "@n8n/n8n-nodes-langchain.lmChatOpenAi",
      1.2,
      {
        model: { __rl: true, mode: "list", value: MODELO },
        options: { temperature: 0.6, topP: 0.9, presencePenalty: 0.2 }
      },
      3200,
      160
    )
  );
  push(...tools(3420, 160));

  // Salida
  push(code("partir_respuesta", PARTIR_JS, 3560, -60));
  push(nodo("ritmo", "n8n-nodes-base.wait", 1.1, { amount: 2, unit: "seconds" }, 3760, -60));
  push(
    httpKapso(
      "Send message",
      "POST",
      `${KAPSO}/${KAPSO_PHONE_ID}/messages`,
      3960,
      -60,
      {
        body:
          '={{ JSON.stringify({ messaging_product: "whatsapp", to: $(\'normalizar\').first().json.sender, type: "text", text: { body: $json.texto } }) }}',
        // Sofi parte la respuesta en 1–3 mensajes. Sin esto, n8n dispara los
        // Send a Kapso casi en paralelo y WhatsApp los muestra en orden de
        // completado (invertido). Batching de a 1, en orden, con intervalo:
        // se mandan secuencialmente y llegan en el orden correcto.
        options: { batching: { batch: { batchSize: 1, batchInterval: 1500 } } }
      }
    )
  );
  // 'Send message' corre una vez por pedazo; 'fin_envio' vuelve a un solo item y
  // arma la lista de mensajes, y 'registrar_saliente' la guarda en un solo POST.
  push(code("fin_envio", FIN_ENVIO_JS, 4060, -60));
  push(
    http(
      "registrar_saliente",
      "POST",
      `=${API}/v1/agent/conversations/{{ $('abrir_conversacion').first().json.conversation.id }}/messages`,
      4260,
      -60,
      {
        body: "={{ JSON.stringify({ mensajes: $json.mensajes }) }}"
      }
    )
  );

  // Resumen periódico
  push(
    si(
      "toca_resumen?",
      "={{ !$('contexto').first().json.resumen || ($('contexto').first().json.mensajes_desde_resumen ?? 0) >= 10 }}",
      "true",
      "",
      4360,
      -60,
      "boolean"
    )
  );
  push(
    nodo(
      "Resumen",
      "@n8n/n8n-nodes-langchain.agent",
      2.2,
      {
        promptType: "define",
        text:
          "=Resumen anterior:\n{{ JSON.stringify($('contexto').first().json.resumen ?? '(no hay)') }}\n\nMensajes nuevos:\n{{ JSON.stringify($('contexto').first().json.mensajes) }}\n{{ $('unir_mensajes').first().json.concat_message }}",
        options: { systemMessage: PROMPT_RESUMEN + SEARCH_MEMORY_RULES }
      },
      4560,
      -140
    )
  );
  push(
    nodo(
      "OpenAI Chat Model Resumen",
      "@n8n/n8n-nodes-langchain.lmChatOpenAi",
      1.2,
      { model: { __rl: true, mode: "list", value: MODELO }, options: { temperature: 0 } },
      4520,
      60
    )
  );
  push(code("limpiar_nulls", SUMMARY_NORMALIZER_CODE, 4760, -140));
  push(
    http(
      "guardar_resumen",
      "PUT",
      `=${API}/v1/agent/conversations/{{ $('abrir_conversacion').first().json.conversation.id }}/resumen`,
      4960,
      -140,
      { body: "={{ JSON.stringify({ resumen: $json.resumen }) }}" }
    )
  );

  const connections = {
    "Webhook Kapso": { main: [[{ node: "fecha_hora", type: "main", index: 0 }]] },
    fecha_hora: { main: [[{ node: "normalizar", type: "main", index: 0 }]] },
    normalizar: { main: [[{ node: "tiene_media?", type: "main", index: 0 }]] },
    "tiene_media?": {
      main: [
        [{ node: "url_media", type: "main", index: 0 }],
        [{ node: "unir_mensajes", type: "main", index: 0 }]
      ]
    },
    url_media: { main: [[{ node: "descargar_media", type: "main", index: 0 }]] },
    descargar_media: { main: [[{ node: "es_audio?", type: "main", index: 0 }]] },
    "es_audio?": {
      main: [
        [{ node: "transcribir", type: "main", index: 0 }],
        [{ node: "analizar_imagen", type: "main", index: 0 }]
      ]
    },
    transcribir: { main: [[{ node: "msg_audio", type: "main", index: 0 }]] },
    msg_audio: { main: [[{ node: "unir_mensajes", type: "main", index: 0 }]] },
    analizar_imagen: { main: [[{ node: "msg_imagen", type: "main", index: 0 }]] },
    msg_imagen: { main: [[{ node: "unir_mensajes", type: "main", index: 0 }]] },
    unir_mensajes: { main: [[{ node: "abrir_conversacion", type: "main", index: 0 }]] },
    abrir_conversacion: { main: [[{ node: "registrar_entrante", type: "main", index: 0 }]] },
    registrar_entrante: { main: [[{ node: "bot_activo?", type: "main", index: 0 }]] },
    "bot_activo?": {
      main: [
        [{ node: "contexto", type: "main", index: 0 }],
        [{ node: "fin_bot_mudo", type: "main", index: 0 }]
      ]
    },
    contexto: { main: [[{ node: "Sofi", type: "main", index: 0 }]] },
    "OpenAI Chat Model": { ai_languageModel: [[{ node: "Sofi", type: "ai_languageModel", index: 0 }]] },
    buscar_propiedades: { ai_tool: [[{ node: "Sofi", type: "ai_tool", index: 0 }]] },
    identificar_propiedad: { ai_tool: [[{ node: "Sofi", type: "ai_tool", index: 0 }]] },
    ver_propiedad: { ai_tool: [[{ node: "Sofi", type: "ai_tool", index: 0 }]] },
    derivar_a_vendedor: { ai_tool: [[{ node: "Sofi", type: "ai_tool", index: 0 }]] },
    Sofi: { main: [[{ node: "partir_respuesta", type: "main", index: 0 }]] },
    partir_respuesta: { main: [[{ node: "ritmo", type: "main", index: 0 }]] },
    ritmo: { main: [[{ node: "Send message", type: "main", index: 0 }]] },
    "Send message": { main: [[{ node: "fin_envio", type: "main", index: 0 }]] },
    fin_envio: { main: [[{ node: "registrar_saliente", type: "main", index: 0 }]] },
    registrar_saliente: { main: [[{ node: "toca_resumen?", type: "main", index: 0 }]] },
    "toca_resumen?": { main: [[{ node: "Resumen", type: "main", index: 0 }], []] },
    "OpenAI Chat Model Resumen": {
      ai_languageModel: [[{ node: "Resumen", type: "ai_languageModel", index: 0 }]]
    },
    Resumen: { main: [[{ node: "limpiar_nulls", type: "main", index: 0 }]] },
    limpiar_nulls: { main: [[{ node: "guardar_resumen", type: "main", index: 0 }]] }
  };

  return {
    name: "lamelas-agente",
    nodes,
    connections,
    settings: { executionOrder: "v1", timezone: "America/Argentina/Tucuman", executionTimeout: 600 },
    meta: { templateCredsSetupCompleted: false },
    tags: []
  };
}

const PROMPT_RESUMEN = `Extraés información de conversaciones de una inmobiliaria de San Miguel de Tucumán, Argentina. Recibís el resumen anterior (puede venir vacío) y los mensajes nuevos, y devolvés el resumen actualizado como JSON válido, sin texto alrededor y sin bloques de código.

Reglas:

1. Solo lo que la persona dijo. No infieras, no completes, no supongas. Si un dato no está, va null (o array vacío). Un resumen honesto y flaco vale más que uno inventado.
2. Nunca borres lo que ya sabías. Partís del resumen anterior y le sumás lo nuevo. Un dato solo cambia si la persona lo corrigió explícitamente.
3. detalles_importantes es lo más valioso: todo lo que la persona dejó caer y le sirve a quien la va a atender (condiciones no negociables, quién decide, mascotas, objeciones, motivos de la mudanza). Ante la duda, incluilo. Cortos y en tercera persona.
4. perfil tiene que ser consistente con la prosa: si presupuesto dice "hasta usd 90.000", entonces presupuesto_max es 90000 y moneda es "USD".
5. property_id se copia textual del campo id que devolvió la búsqueda de propiedades. Si no aparece un id así, va null. Nunca lo armes desde el slug ni el link.
6. operacion es lo que quiere la PERSONA: comprar, alquilar, vender (pone algo suyo en venta o alquiler), tasar, o consulta si no está claro.
7. temperatura: "fria" = curiosea sin plazo; "tibia" = interés real sin definiciones; "caliente" = pidió coordinar, tiene presupuesto o plazo.
8. Español rioplatense, tercera persona, sin emojis y sin formato. Frases cortas.

Campos: nombre, operacion, propiedades_interes[], presupuesto, forma_de_pago, urgencia, detalles_importantes[], estado_conversacion, proximo_paso_sugerido, temperatura, perfil{tipo_propiedad[], ciudad, zonas[], presupuesto_min, presupuesto_max, moneda, dormitorios_min, property_id}.`;

// ── Workflow del canal web ───────────────────────────────────────────────────

function workflowWeb() {
  n = 0;
  const nodes = [];
  const push = (...ns) => (nodes.push(...ns), ns[0]);

  push(
    nodo(
      "Webhook",
      "n8n-nodes-base.webhook",
      2.1,
      { httpMethod: "POST", path: "lamelas-chat", responseMode: "responseNode", options: {} },
      -400,
      0
    )
  );
  push(code("fecha_hora", FECHA_HORA_JS, -200, 0));
  push(
    set(
      "primary_info",
      [
        ["canal", "web"],
        ["contact_id", "={{ $('Webhook').first().json.body.session_id }}"],
        ["username", "={{ $('Webhook').first().json.body.nombre ?? '' }}"],
        ["mensaje_texto", "={{ $('Webhook').first().json.body.mensaje }}"],
        ["property_id", "={{ $('Webhook').first().json.body.property_id ?? '' }}"],
        ["FECHA_HORA", "={{ $json.FECHA_HORA }}"]
      ],
      0,
      0
    )
  );
  // Sin buffer de Redis: en un chat web la gente manda un mensaje por vez y la
  // respuesta es sincrónica. Esperar 12 segundos acá sería absurdo.
  push(
    set("unir_mensajes", [["concat_message", "={{ $('primary_info').first().json.mensaje_texto }}"]], 200, 0)
  );
  push(
    http("abrir_conversacion", "POST", `${API}/v1/agent/conversations`, 400, 0, {
      body:
        '={{ JSON.stringify(Object.assign({ canal: "web", canal_ref: $(\'primary_info\').first().json.contact_id }, $(\'primary_info\').first().json.username ? { nombre: $(\'primary_info\').first().json.username } : {}, $(\'primary_info\').first().json.property_id ? { property_id: $(\'primary_info\').first().json.property_id } : {})) }}'
    })
  );
  push(
    http("registrar_entrante", "POST", `=${API}/v1/agent/conversations/{{ $json.conversation.id }}/messages`, 600, 0, {
      body:
        '={{ JSON.stringify({ mensajes: [{ rol: "lead", tipo: "texto", contenido: $(\'unir_mensajes\').first().json.concat_message }] }) }}'
    })
  );
  push(si("bot_activo?", "={{ $('abrir_conversacion').first().json.conversation.bot_activo }}", "true", "", 800, 0));
  push(
    nodo(
      "responder_silencio",
      "n8n-nodes-base.respondToWebhook",
      1.1,
      { respondWith: "json", responseBody: '={{ JSON.stringify({ mensajes: [] }) }}' },
      1000,
      180
    )
  );
  push(
    http(
      "contexto",
      "GET",
      `=${API}/v1/agent/conversations/{{ $('abrir_conversacion').first().json.conversation.id }}/context`,
      1000,
      -60,
      { qs: [{ name: "k", value: "20" }] }
    )
  );
  push(
    nodo(
      "Sofi",
      "@n8n/n8n-nodes-langchain.agent",
      2.2,
      {
        promptType: "define",
        text:
          "={{ $('unir_mensajes').first().json.concat_message }}\n\n---\nHistorial reciente y resumen de lo que ya sabés:\n{{ JSON.stringify($json) }}",
        options: { returnIntermediateSteps: true, systemMessage: systemMessage() }
      },
      1200,
      -60
    )
  );
  push(
    nodo(
      "OpenAI Chat Model",
      "@n8n/n8n-nodes-langchain.lmChatOpenAi",
      1.2,
      { model: { __rl: true, mode: "list", value: MODELO }, options: { temperature: 0.6, topP: 0.9 } },
      1140,
      160
    )
  );
  push(...tools(1360, 160));
  push(code("partir_respuesta", PARTIR_JS, 1560, -60));
  push(
    http(
      "registrar_saliente",
      "POST",
      `=${API}/v1/agent/conversations/{{ $('abrir_conversacion').first().json.conversation.id }}/messages`,
      1760,
      -60,
      {
        body:
          '={{ JSON.stringify({ mensajes: [{ rol: "agente_ia", tipo: "texto", contenido: $json.texto }] }) }}'
      }
    )
  );
  push(
    nodo(
      "responder",
      "n8n-nodes-base.respondToWebhook",
      1.1,
      {
        respondWith: "json",
        responseBody:
          "={{ JSON.stringify({ mensajes: $('partir_respuesta').all().map((i) => i.json.texto) }) }}"
      },
      1960,
      -60
    )
  );

  return {
    name: "lamelas-agente-web",
    nodes,
    connections: {
      Webhook: { main: [[{ node: "fecha_hora", type: "main", index: 0 }]] },
      fecha_hora: { main: [[{ node: "primary_info", type: "main", index: 0 }]] },
      primary_info: { main: [[{ node: "unir_mensajes", type: "main", index: 0 }]] },
      unir_mensajes: { main: [[{ node: "abrir_conversacion", type: "main", index: 0 }]] },
      abrir_conversacion: { main: [[{ node: "registrar_entrante", type: "main", index: 0 }]] },
      registrar_entrante: { main: [[{ node: "bot_activo?", type: "main", index: 0 }]] },
      "bot_activo?": {
        main: [
          [{ node: "contexto", type: "main", index: 0 }],
          [{ node: "responder_silencio", type: "main", index: 0 }]
        ]
      },
      contexto: { main: [[{ node: "Sofi", type: "main", index: 0 }]] },
      "OpenAI Chat Model": { ai_languageModel: [[{ node: "Sofi", type: "ai_languageModel", index: 0 }]] },
      buscar_propiedades: { ai_tool: [[{ node: "Sofi", type: "ai_tool", index: 0 }]] },
      identificar_propiedad: { ai_tool: [[{ node: "Sofi", type: "ai_tool", index: 0 }]] },
      ver_propiedad: { ai_tool: [[{ node: "Sofi", type: "ai_tool", index: 0 }]] },
      derivar_a_vendedor: { ai_tool: [[{ node: "Sofi", type: "ai_tool", index: 0 }]] },
      Sofi: { main: [[{ node: "partir_respuesta", type: "main", index: 0 }]] },
      partir_respuesta: { main: [[{ node: "registrar_saliente", type: "main", index: 0 }]] },
      registrar_saliente: { main: [[{ node: "responder", type: "main", index: 0 }]] }
    },
    settings: { executionOrder: "v1", timezone: "America/Argentina/Tucuman", executionTimeout: 120 },
    meta: { templateCredsSetupCompleted: false },
    tags: []
  };
}

// ── Workflow del cron de handoffs vencidos ───────────────────────────────────

function workflowCron() {
  n = 0;
  const nodes = [
    nodo(
      "Cada 5 minutos",
      "n8n-nodes-base.scheduleTrigger",
      1.2,
      { rule: { interval: [{ field: "minutes", minutesInterval: 5 }] } },
      -200,
      0
    ),
    http("vencidos", "POST", `${API}/v1/agent/handoffs/vencidos`, 0, 0, { body: "={{ JSON.stringify({}) }}" }),
    nodo(
      "hubo_reasignaciones?",
      "n8n-nodes-base.if",
      2.2,
      {
        conditions: {
          options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 },
          conditions: [
            {
              id: "hubo",
              leftValue: "={{ ($json.reasignados ?? []).length }}",
              rightValue: "={{ 0 }}",
              operator: { type: "number", operation: "gt" }
            }
          ],
          combinator: "and"
        },
        options: {}
      },
      200,
      0
    ),
    nodo("nada_que_hacer", "n8n-nodes-base.noOp", 1, {}, 400, 120),
    code(
      "abrir_reasignaciones",
      `// El backend hace toda la lógica (detectar vencidos, reasignar excluyendo a
// los anteriores, reabrir el handoff). Acá solo se abre la lista para notificar.
return ($json.reasignados ?? []).map((r) => ({ json: r }));`,
      400,
      -60
    ),
    nodo("notificar_vendedor", "n8n-nodes-base.noOp", 1, {}, 600, -60)
  ];

  return {
    name: "lamelas-agente-vencidos",
    nodes,
    connections: {
      "Cada 5 minutos": { main: [[{ node: "vencidos", type: "main", index: 0 }]] },
      vencidos: { main: [[{ node: "hubo_reasignaciones?", type: "main", index: 0 }]] },
      "hubo_reasignaciones?": {
        main: [
          [{ node: "abrir_reasignaciones", type: "main", index: 0 }],
          [{ node: "nada_que_hacer", type: "main", index: 0 }]
        ]
      },
      abrir_reasignaciones: { main: [[{ node: "notificar_vendedor", type: "main", index: 0 }]] }
    },
    settings: { executionOrder: "v1", timezone: "America/Argentina/Tucuman", executionTimeout: 120 },
    meta: { templateCredsSetupCompleted: false },
    tags: []
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────

const wfs = [
  ["lamelas-agente.json", workflowWhatsapp()],
  ["lamelas-agente-web.json", workflowWeb()],
  ["lamelas-agente-vencidos.json", workflowCron()]
];

if (process.argv.includes("--stdout")) {
  console.log(JSON.stringify(wfs[0][1], null, 2));
} else {
  mkdirSync(SALIDA, { recursive: true });
  for (const [archivo, wf] of wfs) {
    writeFileSync(join(SALIDA, archivo), JSON.stringify(wf, null, 2) + "\n");
    console.log(`${archivo}: ${wf.nodes.length} nodos`);
  }
}
