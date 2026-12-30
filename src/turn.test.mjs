import assert from "node:assert/strict";
import test from "node:test";
import { createBackendClient, normalizeEnvelope, runTurn } from "./turn.mjs";

const tenantId = "11111111-1111-4111-8111-111111111111";
const accountId = "22222222-2222-4222-8222-222222222222";
const conversationId = "33333333-3333-4333-8333-333333333333";
const envelope = {
  tenant_id: tenantId, canal: "whatsapp", channel_account_id: accountId,
  provider_conversation_id: "provider-conversation", turn_id: "a".repeat(64),
  data: [{ message: { id: "message-1", conversationId: "provider-conversation",
    sender: { id: "5493811234567", name: "Ana" }, text: "Busco una casa" } }]
};

test("normaliza la identidad del turno y rechaza remitentes mezclados", () => {
  assert.equal(normalizeEnvelope(envelope).messages[0].content, "Busco una casa");
  assert.throws(() => normalizeEnvelope({ ...envelope, data: [envelope.data[0], {
    message: { id: "message-2", sender: { id: "otro" }, text: "Hola" }
  }] }), /remitentes distintos/);
  assert.throws(() => normalizeEnvelope({ ...envelope, data: [{ message: {
    ...envelope.data[0].message, attachments: [{ type: "image", url: "https://example.test/1" }]
  } }] }), /Adjuntos/);
});

test("vista previa registra cada entrada, obtiene contexto y no envía", async () => {
  const calls = [];
  const backend = {
    open: async (turn) => { calls.push(["open", turn.tenantId]); return { conversation: { id: conversationId } }; },
    register: async (_id, turn) => { calls.push(["register", turn.messages[0].id]); },
    context: async () => { calls.push(["context"]); return { conversation: { id: conversationId, bot_activo: true } }; },
    send: async () => { throw new Error("No debe enviar"); }
  };
  const result = await runTurn({ envelope, expectedTenantId: tenantId, backend,
    generate: async ({ context }) => { assert.equal(context.conversation.bot_activo, true); return ["Hola Ana"]; } });
  assert.deepEqual(result, { status: "preview", conversationId, replies: ["Hola Ana"] });
  assert.deepEqual(calls, [["open", tenantId], ["register", "message-1"], ["context"]]);
});

test("bloquea tenant ajeno antes de cualquier acceso y no genera si el bot está inactivo", async () => {
  const backend = { open: async () => ({ conversation: { id: conversationId } }),
    register: async () => {}, context: async () => ({ conversation: { id: conversationId, bot_activo: false } }) };
  await assert.rejects(runTurn({ envelope, expectedTenantId: accountId,
    backend: { open: async () => { throw new Error("Acceso indebido"); } }, generate: async () => ["x"] }), /tenant/);
  assert.deepEqual(await runTurn({ envelope, expectedTenantId: tenantId, backend,
    generate: async () => { throw new Error("No debe generar"); } }), { status: "inactive", conversationId });
});

test("envío en vivo respeta orden, clave estable y cancela al tomar un humano", async () => {
  const calls = [];
  const backend = {
    open: async () => ({ conversation: { id: conversationId } }), register: async () => {},
    context: async () => ({ conversation: { id: conversationId, bot_activo: true } }),
    send: async (...args) => { calls.push(args); return { status: calls.length === 1 ? "sent" : "cancelled" }; }
  };
  const result = await runTurn({ envelope, expectedTenantId: tenantId, backend, live: true,
    generate: async () => ["Primero", "Segundo", "Tercero"] });
  assert.equal(result.status, "cancelled");
  assert.deepEqual(calls, [[conversationId, envelope.turn_id, 0, "Primero"],
    [conversationId, envelope.turn_id, 1, "Segundo"]]);
});

test("cliente usa API key y conserva IDs de proveedor al registrar", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return { ok: true, json: async () => ({ creados: 1 }) };
  };
  const backend = createBackendClient({ apiBaseUrl: "https://api.ubikka.test", apiKey: "tenant-key", fetchImpl });
  await backend.register(conversationId, normalizeEnvelope(envelope));
  assert.equal(calls[0].options.headers["X-Api-Key"], "tenant-key");
  assert.equal(JSON.parse(calls[0].options.body).mensajes[0].provider_message_id, "message-1");
});

test("carga la configuración del mismo tenant cuando no se inyecta generador", async () => {
  const backend = {
    open: async () => ({ conversation: { id: conversationId } }), register: async () => {},
    context: async () => ({ conversation: { id: conversationId, bot_activo: true }, mensajes: [] }),
    config: async () => ({ enabled: true, config: { model: "gpt-5.4-mini", instructions: "Instrucciones propias" } })
  };
  let received;
  const result = await runTurn({ envelope, expectedTenantId: tenantId, backend,
    generatorFactory: (config) => { received = config; return async () => ["Hola"]; } });
  assert.equal(received.model, "gpt-5.4-mini");
  assert.deepEqual(result.replies, ["Hola"]);
});

test("recorrido HTTP completo en vista previa usa una sola credencial y nunca llama a send", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const path = new URL(url).pathname;
    calls.push({ path, method: options.method, key: options.headers["X-Api-Key"], body: options.body && JSON.parse(options.body) });
    const body = path.endsWith("/context")
      ? { conversation: { id: conversationId, bot_activo: true }, mensajes: [{ rol: "lead", contenido: "Busco una casa" }] }
      : path === "/v1/agent/config"
        ? { enabled: true, config: { model: "gpt-5.4-mini", instructions: "Atendé a la inmobiliaria de prueba." } }
        : { conversation: { id: conversationId }, creados: 1 };
    return { ok: true, json: async () => body };
  };
  const backend = createBackendClient({ apiBaseUrl: "https://api.ubikka.test", apiKey: "tenant-key", fetchImpl });
  const result = await runTurn({ envelope, expectedTenantId: tenantId, backend,
    generatorFactory: () => async () => ["¿En qué zona buscás?"] });
  assert.equal(result.status, "preview");
  assert.deepEqual(calls.map((call) => call.path), [
    "/v1/agent/conversations", `/v1/agent/conversations/${conversationId}/messages`,
    `/v1/agent/conversations/${conversationId}/context`, "/v1/agent/config"
  ]);
  assert.ok(calls.every((call) => call.key === "tenant-key"));
  assert.equal(calls[1].body.mensajes[0].provider_message_id, "message-1");
});

test("usa el hilo registrado por el CRM y comprueba la identidad del canal antes de generar", async () => {
  const conversation = { id: conversationId, channel_account_id: accountId,
    provider_conversation_id: envelope.provider_conversation_id, bot_activo: true };
  const input = { envelope: { ...envelope, conversation_id: conversationId }, expectedTenantId: tenantId,
    backend: { context: async () => ({ conversation }) }, generate: async () => ["Hola"] };
  assert.equal((await runTurn(input)).status, "preview");
  conversation.provider_conversation_id = "otro-hilo";
  await assert.rejects(runTurn(input), /otro hilo/);
  conversation.provider_conversation_id = envelope.provider_conversation_id;
  conversation.channel_account_id = tenantId;
  await assert.rejects(runTurn(input), /otro hilo/);
});

test("una respuesta guardada solo confirma si este turno tiene un pedido", async () => {
  for (const pedido_confirmado of [false, true]) {
    const backend = {
      open: async () => ({ conversation: { id: conversationId } }), register: async () => {},
      context: async () => ({ conversation: { id: conversationId, bot_activo: true }, respuesta_durable: true }),
      textosDelTurno: async () => ({ textos: ["Ya lo anoté para el equipo."], pedido_confirmado }),
      send: async () => ({ status: "sent" })
    };
    const result = await runTurn({ envelope, expectedTenantId: tenantId, backend, live: true });
    assert.deepEqual(result.sends, pedido_confirmado ? ["sent"] : []);
  }
});
