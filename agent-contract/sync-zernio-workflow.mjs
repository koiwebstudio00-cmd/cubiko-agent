#!/usr/bin/env node
// Actualiza las partes específicas de Zernio sobre el workflow versionado.
// El flujo todavía no comparte generador con el legado Kapso; mantener estas
// transformaciones estructuradas evita editar a mano el JSON de n8n.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ZERNIO_RESPONSE_CODE, ZERNIO_SEND_CONDITION } from "./zernio-handoff.mjs";
import { queryToolParameters, IMAGE_PROMPT, IMAGE_EXPRESSION, SEARCH_MEMORY_RULES } from "./search-tools.mjs";
import { SUMMARY_NORMALIZER_CODE } from "./summary-tools.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const path = join(root, "n8n", "lamelas-agente-zernio.json");
const workflow = JSON.parse(readFileSync(path, "utf8"));
const node = (name) => {
  const found = workflow.nodes.find((item) => item.name === name);
  if (!found) throw new Error(`No existe el nodo ${name}`);
  return found;
};

const prompt = readFileSync(join(root, "agent-contract", "system-prompt.md"), "utf8");
const promptStart = prompt.match(/^# Rol$/m);
if (!promptStart) throw new Error("system-prompt.md no tiene # Rol");
node("Sofi").parameters.options.systemMessage = "=" + prompt.slice(promptStart.index).trim()
  .replaceAll("{{FECHA_HORA}}", "{{ $('fecha_hora').first().json.FECHA_HORA }}")
  .replaceAll("{{NOMBRE_LEAD}}", "{{ $('abrir_conversacion').first().json.lead.nombre }}");
node("Sofi").parameters.options.returnIntermediateSteps = true;
const tools = JSON.parse(readFileSync(join(root, "agent-contract", "tools.json"), "utf8")).tools;
const handoffTool = tools.find((tool) => tool.name === "derivar_a_vendedor");
node("ver_propiedad").parameters.toolDescription = tools.find((tool) => tool.name === "ver_propiedad").description;
const search = node("buscar_propiedades");
const api = search.parameters.url.replace(/\/v1\/agent\/properties\/?$/, "");
search.parameters = { ...search.parameters, ...queryToolParameters(tools.find((tool) => tool.name === "buscar_propiedades"), api) };
let identify = workflow.nodes.find((item) => item.name === "identificar_propiedad");
if (!identify) {
  identify = { id: "lam-zernio-identify-property", name: "identificar_propiedad", type: search.type,
    typeVersion: search.typeVersion, position: [search.position[0] + 220, search.position[1] + 180],
    ...(search.credentials ? { credentials: structuredClone(search.credentials) } : {}) };
  workflow.nodes.push(identify);
}
identify.parameters = { ...identify.parameters, ...queryToolParameters(tools.find((tool) => tool.name === "identificar_propiedad"), api) };
workflow.connections.identificar_propiedad = { ai_tool: [[{ node: "Sofi", type: "ai_tool", index: 0 }]] };
node("analizar_imagen").parameters.text = IMAGE_PROMPT;
node("msg_imagen").parameters.assignments.assignments.find((assignment) => assignment.name === "texto_media").value = IMAGE_EXPRESSION;
node("transcribir").parameters.options = { ...node("transcribir").parameters.options, language: "es" };
const summary = node("Resumen");
// Replace the generated appendix so repeated synchronizations are idempotent.
summary.parameters.options.systemMessage = summary.parameters.options.systemMessage.split('\n\nMemoria de búsqueda:')[0]
  .replace('si presupuesto dice "hasta usd 90.000", entonces presupuesto_max es 90000 y moneda es "USD"', 'presupuesto_min, presupuesto_max y moneda solo reflejan el presupuesto declarado por la persona') + SEARCH_MEMORY_RULES;
summary.parameters.text = "=Resumen anterior:\n{{ JSON.stringify($('contexto').first().json.resumen ?? '(no hay)') }}\n\nHistorial reciente:\n{{ JSON.stringify($('contexto').first().json.mensajes) }}\n\nEntrada actual:\n{{ $('unir_mensajes').first().json.concat_message }}\n\nMensajes salientes de este turno:\n{{ JSON.stringify($('fin_envio').first().json.mensajes) }}";
node("limpiar_nulls").parameters.jsCode = SUMMARY_NORMALIZER_CODE;
const summaryCondition = node("toca_resumen?").parameters.conditions.conditions[0];
summaryCondition.leftValue =
  "={{ !$('contexto').first().json.resumen || ($('contexto').first().json.mensajes_desde_resumen ?? 0) >= 10 }}";
summaryCondition.rightValue = "";
summaryCondition.operator = { type: "boolean", operation: "true", singleValue: true };
node("derivar_a_vendedor").parameters.toolDescription = handoffTool.description;
// Keep the existing HTTP body and credentials, but align the model's reason guidance.
const motivoDescription = handoffTool.parameters.properties.motivo.description;
node("derivar_a_vendedor").parameters.jsonBody = node("derivar_a_vendedor").parameters.jsonBody
  .replace(/\$fromAI\('motivo',\s*`[^`]*`/, () => "$fromAI('motivo', `" + motivoDescription + "`");
node("partir_respuesta").parameters.jsCode = ZERNIO_RESPONSE_CODE;

const normalizar = node("normalizar");
let code = normalizar.parameters.jsCode;
code = code.replace(
  "    account_id: cuenta.accountId ?? cuenta.id ?? '',\n    tenant_id: body.tenant_id ?? ''",
  "    channel_account_id: body.channel_account_id ?? '',\n" +
    "    account_id: body.zernio_account_id ?? cuenta.accountId ?? cuenta.id ?? '',\n" +
    "    provider_conversation_id: body.provider_conversation_id ?? conversationId,\n" +
    "    source: primero.source ?? '',\n" +
    "    tenant_id: body.tenant_id ?? ''"
);
normalizar.parameters.jsCode = code;
if (!code.includes("channel_account_id: body.channel_account_id")) {
  throw new Error("No se pudo insertar channel_account_id en normalizar");
}

node("abrir_conversacion").parameters.jsonBody =
  '={{ JSON.stringify({ canal: "whatsapp", canal_ref: $(\'normalizar\').first().json.contact_id, nombre: $(\'normalizar\').first().json.username, channel_account_id: $(\'normalizar\').first().json.channel_account_id, provider_conversation_id: $(\'normalizar\').first().json.provider_conversation_id }) }}';

node("registrar_entrante").parameters.jsonBody =
  '={{ JSON.stringify({ mensajes: [{ rol: "lead", tipo: $(\'normalizar\').first().json.type === "text" ? "texto" : ($(\'normalizar\').first().json.type === "audio" ? "audio" : (["image", "sticker"].includes($(\'normalizar\').first().json.type) ? "imagen" : "documento")), contenido: $(\'unir_mensajes\').first().json.concat_message, meta: { provider_message_id: $(\'normalizar\').first().json.wa_message_id, source: $(\'normalizar\').first().json.source, zernio_account_id: $(\'normalizar\').first().json.account_id, provider_conversation_id: $(\'normalizar\').first().json.provider_conversation_id } }] }) }}';

node("Send message").parameters.jsonBody =
  '={{ JSON.stringify({ accountId: $(\'normalizar\').first().json.account_id, message: $(\'partir_respuesta\').item.json.texto }) }}';

if (!workflow.nodes.some((item) => item.name === "media_soportado?")) {
  workflow.nodes.push({
      id: "lam-zernio-media-supported",
      name: "media_soportado?",
      type: "n8n-nodes-base.if",
      typeVersion: 2.2,
      position: [100, 120],
      parameters: {
        conditions: {
          options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 },
          conditions: [
            {
              id: "media-audio",
              leftValue: "={{ $('normalizar').first().json.media_tipo }}",
              rightValue: "audio",
              operator: { type: "string", operation: "equals" }
            },
            {
              id: "media-image",
              leftValue: "={{ $('normalizar').first().json.media_tipo }}",
              rightValue: "image",
              operator: { type: "string", operation: "equals" }
            },
            {
              id: "media-sticker",
              leftValue: "={{ $('normalizar').first().json.media_tipo }}",
              rightValue: "sticker",
              operator: { type: "string", operation: "equals" }
            }
          ],
          combinator: "or"
        },
        options: {}
      }
    });
}

if (!workflow.nodes.some((item) => item.name === "es_imagen?")) {
  workflow.nodes.push({
      id: "lam-zernio-media-kind",
      name: "es_imagen?",
      type: "n8n-nodes-base.if",
      typeVersion: 2.2,
      position: [800, 260],
      parameters: {
        conditions: {
          options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 },
          conditions: [
            {
              id: "es-imagen",
              leftValue: "={{ $('normalizar').first().json.media_tipo }}",
              rightValue: "image",
              operator: { type: "string", operation: "equals" }
            },
            {
              id: "es-sticker",
              leftValue: "={{ $('normalizar').first().json.media_tipo }}",
              rightValue: "sticker",
              operator: { type: "string", operation: "equals" }
            }
          ],
          combinator: "or"
        },
        options: {}
      }
    });
}

if (!workflow.nodes.some((item) => item.name === "msg_media_no_soportado")) {
  workflow.nodes.push({
      id: "lam-zernio-media-unsupported",
      name: "msg_media_no_soportado",
      type: "n8n-nodes-base.set",
      typeVersion: 3.4,
      position: [1000, 340],
      parameters: {
        assignments: {
          assignments: [
            {
              id: "msg-media-no-soportado-0",
              name: "texto_media",
              value: "={{ '[ARCHIVO_NO_SOPORTADO] Tipo: ' + $('normalizar').first().json.media_tipo + '. Pedir una imagen, un audio o una referencia escrita.' }}",
              type: "string"
            }
          ]
        },
        options: {}
      }
    });
}

workflow.connections["tiene_media?"] = {
  main: [
    [{ node: "media_soportado?", type: "main", index: 0 }],
    [{ node: "unir_mensajes", type: "main", index: 0 }]
  ]
};
workflow.connections["media_soportado?"] = {
  main: [
    [{ node: "descargar_media", type: "main", index: 0 }],
    [{ node: "msg_media_no_soportado", type: "main", index: 0 }]
  ]
};

workflow.connections["es_audio?"] = {
  main: [
    [{ node: "transcribir", type: "main", index: 0 }],
    [{ node: "es_imagen?", type: "main", index: 0 }]
  ]
};
workflow.connections["es_imagen?"] = {
  main: [
    [{ node: "analizar_imagen", type: "main", index: 0 }],
    [{ node: "msg_media_no_soportado", type: "main", index: 0 }]
  ]
};
workflow.connections.msg_media_no_soportado = {
  main: [[{ node: "unir_mensajes", type: "main", index: 0 }]]
};

if (!workflow.nodes.some((item) => item.name === "estado_antes_de_enviar")) {
  workflow.nodes.push(
    {
      id: "lam-zernio-guard-1",
      name: "estado_antes_de_enviar",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [3860, -60],
      parameters: {
        method: "GET",
        url: "=https://api.inmobiliarialyc.com.ar/v1/agent/conversations/{{ $('abrir_conversacion').first().json.conversation.id }}/context",
        authentication: "genericCredentialType",
        genericAuthType: "httpHeaderAuth",
        options: {}
      }
    },
    {
      id: "lam-zernio-guard-2",
      name: "bot_sigue_activo?",
      type: "n8n-nodes-base.if",
      typeVersion: 2.2,
      position: [3960, -60],
      parameters: {
        conditions: {
          options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 },
          conditions: [
            {
              id: "bot-sigue-activo",
              leftValue: "={{ $json.conversation.bot_activo }}",
              rightValue: "",
              operator: { type: "boolean", operation: "true", singleValue: true }
            }
          ],
          combinator: "and"
        },
        options: {}
      }
    },
    {
      id: "lam-zernio-guard-3",
      name: "fin_intervencion_humana",
      type: "n8n-nodes-base.noOp",
      typeVersion: 1,
      position: [4160, 120],
      parameters: {}
    }
  );
}

workflow.connections.ritmo = {
  main: [[{ node: "estado_antes_de_enviar", type: "main", index: 0 }]]
};
workflow.connections.estado_antes_de_enviar = {
  main: [[{ node: "bot_sigue_activo?", type: "main", index: 0 }]]
};
workflow.connections["bot_sigue_activo?"] = {
  main: [
    [{ node: "Send message", type: "main", index: 0 }],
    [{ node: "fin_intervencion_humana", type: "main", index: 0 }]
  ]
};
node("bot_sigue_activo?").parameters.conditions.conditions[0].leftValue = ZERNIO_SEND_CONDITION;

if (!node("abrir_conversacion").parameters.jsonBody.includes("provider_conversation_id")) {
  throw new Error("abrir_conversacion quedó sin identidad Zernio");
}

writeFileSync(path, JSON.stringify(workflow, null, 2) + "\n");
console.log("lamelas-agente-zernio.json sincronizado");
