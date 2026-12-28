import assert from "node:assert/strict";
import test from "node:test";
import { createHandoffTool, handoffNotice } from "./handoff-tool.mjs";
import { createTextGenerator } from "./generator.mjs";
import { runTurn } from "./turn.mjs";

const conversationId = "33333333-3333-4333-8333-333333333333";
const handoffId = "44444444-4444-4444-8444-444444444444";
const turnId = "a".repeat(64);
const tenantId = "11111111-1111-4111-8111-111111111111";
const envelope = { tenant_id: tenantId, canal: "whatsapp",
  channel_account_id: "22222222-2222-4222-8222-222222222222",
  provider_conversation_id: "provider-conversation", turn_id: turnId,
  data: [{ message: { id: "m1", sender: { id: "5493811234567" }, text: "Quiero hablar con alguien" } }] };

test("la herramienta exige confirmación real del backend", async () => {
  let captured;
  const response = { handoff: { id: handoffId, resultado: "pendiente" },
    conversation: { id: conversationId, estado: "esperando_humano", bot_activo: false } };
  const tool = createHandoffTool({ handoff: async (id, turn, reason) => {
    assert.deepEqual([id, turn, reason], [conversationId, turnId, "pedido_humano"]);
    return response;
  } }, conversationId, turnId, (value) => { captured = value; });
  assert.deepEqual(await tool.execute({ motivo: "pedido_humano" }),
    { confirmado: true, motivo: "pedido_humano" });
  assert.deepEqual(captured, { id: handoffId, motivo: "pedido_humano" });
  assert.match(handoffNotice("pedido_humano"), /te escriben por acá/);
  const invalid = createHandoffTool({ handoff: async () => ({ ...response,
    conversation: { ...response.conversation, bot_activo: true } }) }, conversationId, turnId,
    () => { throw new Error("No debe confirmar"); });
  await assert.rejects(invalid.execute({ motivo: "pedido_humano" }), /no confirmó/);
});

test("la vista previa no expone derivación y el modo real ignora el texto libre tras confirmar", async () => {
  let tools;
  const backend = { handoff: async () => ({ handoff: { id: handoffId, resultado: "pendiente" },
    conversation: { id: conversationId, estado: "esperando_humano", bot_activo: false } }) };
  const generator = createTextGenerator({ model: "gpt-5.4-mini", instructions: "Atendé a la inmobiliaria.", backend,
    agentFactory: (options) => { tools = options.tools; return { generate: async () => {
      if (tools.derivar_a_vendedor) await tools.derivar_a_vendedor.execute({ motivo: "visita" });
      return { text: "El modelo quiso mandar otro texto" };
    } }; } });
  const context = { conversation: { bot_activo: true }, mensajes: [] };
  assert.deepEqual(await generator({ context, turn: { turnId }, conversationId, live: false }),
    ["El modelo quiso mandar otro texto"]);
  assert.equal(tools.derivar_a_vendedor, undefined);
  const live = await generator({ context, turn: { turnId }, conversationId, live: true });
  assert.deepEqual(live, { replies: [handoffNotice("visita")], handoffId });
});

test("un pase confirmado envía sólo el aviso canónico con handoff_id", async () => {
  const calls = [];
  const backend = { open: async () => ({ conversation: { id: conversationId } }),
    register: async () => {}, context: async () => ({ conversation: { id: conversationId, bot_activo: true } }),
    send: async (...args) => { calls.push(args); return { status: "sent" }; } };
  const result = await runTurn({ envelope, expectedTenantId: tenantId, backend, live: true,
    generate: async () => ({ replies: [handoffNotice("visita")], handoffId }) });
  assert.equal(result.handoffId, handoffId);
  assert.deepEqual(calls, [[conversationId, turnId, 0, handoffNotice("visita"), handoffId]]);
});

test("si falla el modelo después de confirmar el pase, conserva el aviso canónico", async () => {
  const backend = { handoff: async () => ({ handoff: { id: handoffId, resultado: "pendiente" },
    conversation: { id: conversationId, estado: "esperando_humano", bot_activo: false } }) };
  const generator = createTextGenerator({ model: "gpt-5.4-mini", instructions: "Atendé a la inmobiliaria.", backend,
    agentFactory: ({ tools }) => ({ generate: async () => {
      await tools.derivar_a_vendedor.execute({ motivo: "pedido_humano" });
      throw new Error("falló el modelo después de derivar");
    } }) });
  assert.deepEqual(await generator({ context: { conversation: { bot_activo: true }, mensajes: [] },
    turn: { turnId }, conversationId, live: true }),
  { replies: [handoffNotice("pedido_humano")], handoffId });
});

test("reintento después del pase recupera el aviso sin generar otro ni derivar de nuevo", async () => {
  const calls = [];
  const backend = {
    open: async () => ({ conversation: { id: conversationId } }), register: async () => {},
    context: async () => ({ conversation: { id: conversationId, estado: "esperando_humano", bot_activo: false } }),
    handoffStatus: async (...args) => { calls.push(["status", ...args]); return {
      handoff: { id: handoffId, motivo: "visita", resultado: "pendiente" },
      conversation: { id: conversationId, estado: "esperando_humano", bot_activo: false }
    }; },
    send: async (...args) => { calls.push(["send", ...args]); return { status: "replayed" }; }
  };
  const result = await runTurn({ envelope, expectedTenantId: tenantId, backend, live: true,
    generate: async () => { throw new Error("No debe generar otra respuesta"); } });
  assert.equal(result.status, "handoff_sent");
  assert.deepEqual(calls, [
    ["status", conversationId, turnId],
    ["send", conversationId, turnId, 0, handoffNotice("visita"), handoffId]
  ]);
});

test("el aviso del pase depende del motivo, de lo verificado y de quién atiende", () => {
  const vacia = { herramienta: "buscar_propiedades", entrada: {}, salida: { total: 0, filtros_aplicados: { operacion: "alquiler", tipo: "casa" } } };
  const sinIdentificar = (referencia) => ({ herramienta: "identificar_propiedad", entrada: { referencia }, salida: { resultado: "no_identificada" } });
  assert.equal(handoffNotice("visita", { quien: "José" }), "Dale, José te escribe por acá para coordinar la visita.");
  assert.match(handoffNotice("tasacion"), /te escriben por acá para hablar de tu propiedad/);
  assert.match(handoffNotice("fuera_de_alcance", { pasos: [vacia, vacia] }), /^Por ahora no tengo opciones/);
  assert.doesNotMatch(handoffNotice("fuera_de_alcance", { pasos: [vacia] }), /no tengo opciones/);
  assert.match(handoffNotice("fuera_de_alcance", { pasos: [sinIdentificar("El Tala 865")] }), /cuál es la propiedad/);
  assert.match(handoffNotice("fuera_de_alcance", { pasos: [sinIdentificar("El Tala 865"), sinIdentificar("Los Ceibos 1324")] }), /esas propiedades/);
  assert.match(handoffNotice("fuera_de_alcance", { pasos: [{ herramienta: "ver_propiedad", entrada: {}, fallo: true }] }), /No pude verificar/);
});

test("el pase le lleva al equipo lo que se habló", async () => {
  let enviado;
  const tool = createHandoffTool({ handoff: async (...args) => { enviado = args[3];
    return { handoff: { id: handoffId, resultado: "pendiente" }, conversation: { id: conversationId, estado: "esperando_humano", bot_activo: false } }; } },
  conversationId, turnId, () => {});
  await tool.execute({ motivo: "tasacion", pedido: "Quiere vender su casa", detalles: ["Tres dormitorios"], proximo_paso: "Preguntar la zona" });
  assert.deepEqual(enviado, { estado_conversacion: "Quiere vender su casa", detalles_importantes: ["Tres dormitorios"], proximo_paso_sugerido: "Preguntar la zona" });
});

test("la simulación muestra el pase sin derivar a nadie", async () => {
  const generator = createTextGenerator({ quien_atiende: "José", backend: { handoff: assert.fail },
    agentFactory: ({ tools }) => ({ generate: async () => {
      await tools.derivar_a_vendedor.execute({ motivo: "visita" });
      return { text: "" };
    } }) });
  assert.deepEqual(await generator({ context: { conversation: { bot_activo: true }, mensajes: [] }, turn: { messages: [] }, simulacion: true }),
    ["Dale, José te escribe por acá para coordinar la visita."]);
});
