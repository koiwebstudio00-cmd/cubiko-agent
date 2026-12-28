import assert from "node:assert/strict";
import test from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { createTextGenerator } from "./generator.mjs";
import { createBackendClient } from "./turn.mjs";

const turno = { turnId: "c".repeat(64), messages: [{ id: "entrada-1", content: "Se rompió el termotanque" }] };
const contrato = "11111111-1111-4111-8111-111111111111";
const contactos = [{ nombre: "Ana", rol: "inquilino", contrato_id: contrato, propiedad: "Depto Belgrano",
  direccion: "Belgrano 100", estado: "vigente" }];
const contexto = (alquileres) => ({ conversation: { bot_activo: true }, mensajes: [], ficha: {}, ...(alquileres && { alquileres }) });
const pedido = { tipo: "reparacion", titulo: "Termotanque roto", detalle: "No calienta desde ayer.",
  contrato_id: contrato, nombre: null, direccion: null };

function respuesta(content, motivo) {
  return { content, finishReason: { unified: motivo, raw: motivo },
    usage: { inputTokens: { total: 20 }, outputTokens: { total: 12 } }, warnings: [] };
}
const herramienta = (toolName, input, toolCallId = toolName) =>
  respuesta([{ type: "tool-call", toolName, toolCallId, input: JSON.stringify(input) }], "tool-calls");
const texto = (text) => respuesta([{ type: "text", text }], "stop");

function preparar(pasos, responder = () => ({ registrado: true, prioridad: "alta" })) {
  const modelo = new MockLanguageModelV4({ doGenerate: pasos });
  const pedidos = [];
  const backend = createBackendClient({ apiBaseUrl: "https://crm.test", serviceToken: "token-de-prueba",
    fetchImpl: async (url, opciones) => {
      if (url.pathname.endsWith("/ficha")) return Response.json({ ficha: {} });
      assert.equal(url.pathname, "/v1/agent/conversations/hilo-1/pedido-alquiler");
      pedidos.push(JSON.parse(opciones.body));
      const cuerpo = responder(pedidos.length);
      return cuerpo ? Response.json(cuerpo) : new Response("{}", { status: 500 });
    } });
  const generar = createTextGenerator({ model: "modelo", instructions: "Atendé las consultas.", backend, modelFactory: () => modelo });
  return { modelo, pedidos, generar };
}
const ficha = () => herramienta("registrar_ficha", { cambios: [] });

test("anota el pedido con el turno y sigue la conversación", async () => {
  const { modelo, pedidos, generar } = preparar([ficha(), herramienta("registrar_pedido_alquiler", pedido), texto("Listo, Ana, ya lo dejo anotado.")]);
  const respuestas = await generar({ context: contexto({ contactos, pedidos: [] }), turn: turno, conversationId: "hilo-1", live: true });
  assert.deepEqual(respuestas, ["Listo, Ana, ya lo dejo anotado."]);
  const { nombre: _n, direccion: _d, ...enviado } = pedido;
  assert.deepEqual(pedidos, [{ turn_id: turno.turnId, ...enviado }]);
  const primera = JSON.stringify(modelo.doGenerateCalls[0].prompt);
  assert.match(primera, /Depto Belgrano/);
  assert.match(primera, /No informes importes/);
  // La prioridad la decide el backend y no vuelve al modelo.
  assert.doesNotMatch(JSON.stringify(modelo.doGenerateCalls[2].prompt), /"prioridad":"alta"/);
});

test("pregunta por la propiedad cuando hay más de una y después la usa", async () => {
  const opciones = [contactos[0], { ...contactos[0], contrato_id: "22222222-2222-4222-8222-222222222222", propiedad: "Casa Salta" }];
  const { modelo, pedidos, generar } = preparar([ficha(), herramienta("registrar_pedido_alquiler", { ...pedido, contrato_id: null }),
    texto("¿Es por el depto de Belgrano o por la casa de Salta?")], () => ({ registrado: false, motivo: "elegir_propiedad", opciones }));
  assert.deepEqual(await generar({ context: contexto({ contactos: opciones, pedidos: [] }), turn: turno, conversationId: "hilo-1", live: true }),
    ["¿Es por el depto de Belgrano o por la casa de Salta?"]);
  assert.equal("contrato_id" in pedidos[0], false);
  assert.match(JSON.stringify(modelo.doGenerateCalls[2].prompt), /Casa Salta/);
});

test("un fallo del backend llega al modelo como error, nunca como pedido anotado", async () => {
  const { modelo, generar } = preparar([ficha(), herramienta("registrar_pedido_alquiler", pedido),
    texto("No pude anotarlo, dame un momento.")], () => null);
  await generar({ context: contexto({ contactos, pedidos: [] }), turn: turno, conversationId: "hilo-1", live: true });
  const final = JSON.stringify(modelo.doGenerateCalls[2].prompt);
  assert.match(final, /respondió 500/);
  assert.doesNotMatch(final, /"registrado":true/);
});

test("muestra lo ya anotado y avisa si el teléfono no se reconoce", async () => {
  const { modelo, generar } = preparar([ficha(), texto("Lo están viendo.")]);
  await generar({ context: contexto({ contactos: [], pedidos: [{ tipo: "reclamo", titulo: "Reclamo: Humedad", estado: "en_curso" }] }),
    turn: turno, conversationId: "hilo-1", live: true });
  const prompt = JSON.stringify(modelo.doGenerateCalls[0].prompt);
  assert.match(prompt, /no figura en ningún alquiler/);
  assert.match(prompt, /Humedad/);
});

test("la vista previa y un backend anterior no ofrecen la herramienta", async () => {
  for (const [live, alquileres] of [[false, { contactos, pedidos: [] }], [true, undefined]]) {
    let opciones;
    const generar = createTextGenerator({ model: "modelo", instructions: "Atendé.", backend: {},
      agentFactory: (o) => { opciones = o; return { generate: async () => ({ text: "Hola" }) }; } });
    await generar({ context: { conversation: { bot_activo: true }, mensajes: [], ...(alquileres && { alquileres }) },
      turn: turno, conversationId: "hilo-1", live });
    assert.equal("registrar_pedido_alquiler" in opciones.tools, false);
    assert.doesNotMatch(opciones.instructions, /registrar_pedido_alquiler/);
  }
});
