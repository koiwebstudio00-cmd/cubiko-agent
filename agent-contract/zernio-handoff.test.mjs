import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { prepareZernioResponse, canSendZernioResponse, ZERNIO_RESPONSE_CODE, ZERNIO_SEND_CONDITION } from "./zernio-handoff.mjs";

const conversationId = "conversation-1";
const confirmation = "Te deriv\u00e9 al equipo de ventas. Un agente de ventas se va a comunicar con vos por ac\u00e1 para brindarte una mejor atenci\u00f3n.";
const payload = {
  handoff: { id: "handoff-1", resultado: "pendiente" },
  conversation: { id: conversationId, estado: "esperando_humano", bot_activo: false }
};
const context = (estado) => ({ conversation: { id: conversationId, estado, bot_activo: estado === "bot" } });
const result = (observation, motivo = "pedido_humano") => ({
  output: "Primera respuesta ||| Otra propiedad ||| Otra despedida",
  intermediateSteps: [{ action: { tool: "derivar_a_vendedor", toolInput: { motivo } }, observation }]
});

test("visits and sales get their own approved acknowledgement", () => {
  for (const [reason, expected] of [
    ["visita", "Bien, un agente de ventas se va a comunicar con vos para que coordinen mejor"],
    ["tasacion", "Bien, te voy a derivar con un agente especializado"]
  ]) {
    const items = prepareZernioResponse(result(payload, reason), conversationId);
    assert.equal(items.length, 1);
    assert.equal(items[0].json.texto, expected);
    assert.equal(canSendZernioResponse(context("humano"), items[0].json), false);
    const failed = prepareZernioResponse(result({ error: "Unavailable" }, reason), conversationId)[0].json;
    assert.match(failed.texto, /No pude confirmar/);
  }
});

test("unknown property uses its approved notice while other blocked searches keep the general one", () => {
  const notice = "Te deriv\u00e9 con un agente de ventas para que tome tu consulta";
  const identifiedFailure = { ...result(payload, "fuera_de_alcance"), output: notice };
  assert.equal(prepareZernioResponse(identifiedFailure, conversationId)[0].json.texto, notice);
  assert.equal(prepareZernioResponse(result(payload, "fuera_de_alcance"), conversationId)[0].json.texto, confirmation);
  const failed = { ...result({ error: "Unavailable" }, "fuera_de_alcance"), output: notice };
  assert.match(prepareZernioResponse(failed, conversationId)[0].json.texto, /No pude confirmar/);
});

test("reason may be serialized; missing or malformed input keeps the safe default", () => {
  for (const [input, expected] of [
    [JSON.stringify({ motivo: "visita" }), "Bien, un agente de ventas se va a comunicar con vos para que coordinen mejor"],
    [undefined, confirmation], ["invalid-json", confirmation]
  ]) {
    const r = result(payload);
    r.intermediateSteps[0].action.toolInput = input;
    assert.equal(prepareZernioResponse(r, conversationId)[0].json.texto, expected);
  }
});

test("an identified publication can receive a normal answer without a handoff", () => {
  const reply = "La propiedad que viste en Instagram es esta unidad del inventario.";
  const items = prepareZernioResponse({ output: reply, intermediateSteps: [{ action: { tool: "ver_propiedad" }, observation: { property: { id: "property-1" } } }] }, conversationId);
  assert.equal(items[0].json.texto, reply);
  assert.equal(items[0].json.handoff_id, null);
  assert.equal(canSendZernioResponse(context("bot"), items[0].json), true);
});

test("successful handoff emits exactly one canonical acknowledgement, not the model's other replies", () => {
  const items = prepareZernioResponse(result(JSON.stringify(payload)), conversationId);
  assert.equal(items.length, 1);
  assert.equal(items[0].json.texto, confirmation);
  assert.equal(items[0].json.handoff_id, "handoff-1");
  assert.equal(canSendZernioResponse(context("esperando_humano"), items[0].json), true);
});

test("accepts structured and serialized single-result tool observations", () => {
  for (const value of [payload, [payload], JSON.stringify([payload]), { content: [{ type: "text", text: JSON.stringify(payload) }] }]) {
    assert.equal(prepareZernioResponse(result(value), conversationId)[0].json.texto, confirmation);
  }
});

test("tool errors, unknown shapes, and a success claim without API evidence do not announce a handoff", () => {
  for (const value of ["Success", "[object Object]", null, { error: "No sellers" }, { ...payload, isError: true }, [payload, payload]]) {
    const message = prepareZernioResponse(result(value), conversationId)[0].json;
    assert.equal(message.handoff_id, null);
    assert.match(message.texto, /No pude confirmar/);
    assert.equal(canSendZernioResponse(context("bot"), message), true);
    assert.equal(canSendZernioResponse(context("esperando_humano"), message), false);
  }
});

test("mismatched conversation, missing handoff, or invalid state fail closed", () => {
  for (const value of [
    { ...payload, handoff: {} },
    { ...payload, conversation: { ...payload.conversation, id: "other" } },
    { ...payload, conversation: { ...payload.conversation, estado: "humano" } },
    { ...payload, conversation: { ...payload.conversation, bot_activo: true } },
    { ...payload, handoff: { id: "handoff-1", resultado: "tomado" } }
  ]) assert.equal(prepareZernioResponse(result(value), conversationId)[0].json.handoff_id, null);
});

test("human intervention and absence notices block even a prepared acknowledgement", () => {
  const message = prepareZernioResponse(result(payload), conversationId)[0].json;
  for (const estado of ["humano", "cerrada", "bot"]) {
    assert.equal(canSendZernioResponse(context(estado), message), false);
  }
  assert.equal(canSendZernioResponse({ conversation: { ...payload.conversation, id: "other" } }, message), false);
  assert.equal(canSendZernioResponse(null, message), false);
});

test("normal replies keep the existing split and cannot bypass human mode", () => {
  const messages = prepareZernioResponse({ output: "Uno ||| Dos ||| Tres ||| Cuatro" }, conversationId);
  assert.deepEqual(messages.map((item) => item.json.texto), ["Uno", "Dos", "Tres"]);
  for (const { json: message } of messages) {
    assert.equal(canSendZernioResponse(context("bot"), message), true);
    for (const estado of ["esperando_humano", "humano", "cerrada"]) {
      assert.equal(canSendZernioResponse(context(estado), message), false);
    }
  }
});

test("previous handoffs in conversation history do not authorize a confirmation in the current turn", () => {
  const message = prepareZernioResponse({ output: "Hola", intermediateSteps: [{ action: { tool: "buscar_propiedades" }, observation: payload }] }, conversationId)[0].json;
  assert.equal(message.handoff_id, null);
  assert.equal(canSendZernioResponse(context("esperando_humano"), message), false);
});

test("after release, a new successful handoff can be acknowledged", () => {
  const message = prepareZernioResponse(result({ ...payload, handoff: { ...payload.handoff, id: "handoff-2" } }), conversationId)[0].json;
  assert.equal(message.handoff_id, "handoff-2");
  assert.equal(canSendZernioResponse(context("esperando_humano"), message), true);
});

test("embedded n8n code and condition execute with the same policy", () => {
  const $ = (name) => {
    assert.equal(name, "abrir_conversacion");
    return { first: () => ({ json: { conversation: { id: conversationId } } }) };
  };
  const items = new Function("$json", "$", ZERNIO_RESPONSE_CODE)(result(JSON.stringify(payload)), $);
  const evaluate = new Function("$json", "$", "return " + ZERNIO_SEND_CONDITION.slice(3, -2));
  const part = (name) => {
    assert.equal(name, "partir_respuesta");
    return { item: items[0] };
  };
  assert.equal(items[0].json.texto, confirmation);
  assert.equal(evaluate(context("esperando_humano"), part), true);
  assert.equal(evaluate(context("humano"), part), false);
});

test("versioned workflow embeds the tested code and guards before sending", () => {
  const workflow = JSON.parse(readFileSync(new URL("../n8n/lamelas-agente-zernio.json", import.meta.url), "utf8"));
  const node = (name) => workflow.nodes.find((item) => item.name === name);
  assert.equal(node("Sofi").parameters.options.returnIntermediateSteps, true);
  assert.equal(node("partir_respuesta").parameters.jsCode, ZERNIO_RESPONSE_CODE);
  assert.equal(node("bot_sigue_activo?").parameters.conditions.conditions[0].leftValue, ZERNIO_SEND_CONDITION);
  assert.equal(workflow.connections.ritmo.main[0][0].node, "estado_antes_de_enviar");
  assert.equal(workflow.connections["bot_sigue_activo?"].main[1][0].node, "fin_intervencion_humana");
});

test("Zernio embeds the canonical prompt and both handoff descriptions", () => {
  const workflow = JSON.parse(readFileSync(new URL("../n8n/lamelas-agente-zernio.json", import.meta.url), "utf8"));
  const tool = JSON.parse(readFileSync(new URL("./tools.json", import.meta.url), "utf8"))
    .tools.find((item) => item.name === "derivar_a_vendedor");
  const markdown = readFileSync(new URL("./system-prompt.md", import.meta.url), "utf8");
  const prompt = markdown.slice(markdown.match(/^# Rol$/m).index).trim()
    .replaceAll("{{FECHA_HORA}}", "{{ $('fecha_hora').first().json.FECHA_HORA }}")
    .replaceAll("{{NOMBRE_LEAD}}", "{{ $('abrir_conversacion').first().json.lead.nombre }}");
  assert.equal(workflow.nodes.find((node) => node.name === "Sofi").parameters.options.systemMessage, "=" + prompt);
  const handoff = workflow.nodes.find((node) => node.name === "derivar_a_vendedor");
  assert.equal(handoff.parameters.toolDescription, tool.description);
  assert.ok(handoff.parameters.jsonBody.includes(tool.parameters.properties.motivo.description));
});

test("legacy generator reads the updated handoff contract without rewriting other workflows", () => {
  const workflow = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./build-n8n.mjs", import.meta.url)), "--stdout"], { encoding: "utf8" }));
  const tool = JSON.parse(readFileSync(new URL("./tools.json", import.meta.url), "utf8"))
    .tools.find((item) => item.name === "derivar_a_vendedor");
  assert.equal(workflow.nodes.find((node) => node.name === "derivar_a_vendedor").parameters.toolDescription, tool.description);
});
