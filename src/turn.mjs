import { dispatchReply } from "./dispatch.mjs";
import { createTextGenerator } from "./generator.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TURN = /^[0-9a-f]{64}$/;

function required(value, name, max = 512) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new Error(`${name} inválido`);
  }
  return value.trim();
}

/** Contrato del worker de Zernio. Cada mensaje se conserva individualmente. */
export function normalizeEnvelope(input) {
  if (!input || typeof input !== "object") throw new Error("Envelope inválido");
  const tenantId = required(input.tenant_id, "tenant_id", 36);
  const channelAccountId = required(input.channel_account_id, "channel_account_id", 36);
  const providerConversationId = required(input.provider_conversation_id, "provider_conversation_id", 200);
  const turnId = required(input.turn_id, "turn_id", 64);
  if (!UUID.test(tenantId) || !UUID.test(channelAccountId) || !TURN.test(turnId) || input.canal !== "whatsapp") {
    throw new Error("Identidad del turno inválida");
  }
  if (!Array.isArray(input.data) || input.data.length < 1 || input.data.length > 20) {
    throw new Error("Ráfaga vacía o demasiado larga");
  }
  let contactId;
  let name;
  const messages = input.data.map((event) => {
    const message = event?.message;
    const id = required(message?.platformMessageId ?? message?.id, "message.id");
    const sender = required(message?.sender?.id ?? event?.conversation?.participantId, "sender.id", 120);
    if (contactId && sender !== contactId) throw new Error("Ráfaga con remitentes distintos");
    contactId = sender;
    name ||= message?.sender?.name ?? event?.conversation?.participantName;
    if (message?.conversationId && message.conversationId !== providerConversationId) {
      throw new Error("Ráfaga con conversaciones distintas");
    }
    if (message?.attachments?.length) throw new Error("Adjuntos aún no soportados por el motor en código");
    const content = required(typeof message?.text === "string" ? message.text : message?.text?.body, "message.text", 10000);
    return { id, content, source: message?.source ?? null };
  });
  return { tenantId, channelAccountId, providerConversationId, turnId, contactId,
    name: typeof name === "string" ? name.slice(0, 200) : undefined, messages };
}

export function createBackendClient({ apiBaseUrl, apiKey, fetchImpl = fetch }) {
  if (!/^https?:\/\//.test(apiBaseUrl) || !apiKey) throw new Error("Backend del agente sin configurar");
  async function request(path, method = "GET", body) {
    const response = await fetchImpl(new URL(path, apiBaseUrl), {
      method,
      headers: { "X-Api-Key": apiKey, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(`Backend del agente respondió ${response.status} en ${method} ${path}`);
    return response.json();
  }
  return {
    open: (turn) => request("/v1/agent/conversations", "POST", {
      canal: "whatsapp", canal_ref: turn.contactId, nombre: turn.name,
      channel_account_id: turn.channelAccountId,
      provider_conversation_id: turn.providerConversationId
    }),
    register: (conversationId, turn) => request(`/v1/agent/conversations/${encodeURIComponent(conversationId)}/messages`, "POST", {
      mensajes: turn.messages.map((message) => ({
        rol: "lead", tipo: "texto", contenido: message.content,
        provider_message_id: message.id,
        meta: { source: message.source, turn_id: turn.turnId }
      }))
    }),
    context: (conversationId) => request(`/v1/agent/conversations/${encodeURIComponent(conversationId)}/context?k=20`),
    config: () => request("/v1/agent/config"),
    searchProperties: (filters) => request(`/v1/agent/properties?${new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])
    ).toString()}`),
    identifyProperty: (reference) => request(`/v1/agent/properties/identify?${new URLSearchParams({ referencia: reference })}`),
    getProperty: (idOrSlug) => request(`/v1/agent/properties/${encodeURIComponent(idOrSlug)}`),
    send: (conversationId, turnId, index, content) => dispatchReply({
      apiBaseUrl, apiKey, conversationId, turnId, index, content, fetchImpl
    })
  };
}

/** `generate` recibe el contexto del tenant y devuelve 1 a 3 textos. */
export async function runTurn({ envelope, expectedTenantId, backend, generate, generatorFactory = createTextGenerator, live = false }) {
  const turn = normalizeEnvelope(envelope);
  if (turn.tenantId !== expectedTenantId) throw new Error("El tenant del turno no coincide con la credencial");
  const opened = await backend.open(turn);
  const conversationId = required(opened?.conversation?.id, "conversation.id", 36);
  await backend.register(conversationId, turn);
  const context = await backend.context(conversationId);
  if (context?.conversation?.id !== conversationId) throw new Error("Contexto de otra conversación");
  if (!context.conversation.bot_activo) return { status: "inactive", conversationId };
  if (!generate) {
    const settings = await backend.config();
    if (!settings?.enabled || !settings.config) throw new Error("Agente del tenant sin configuración activa");
    generate = generatorFactory({ ...settings.config, backend });
  }
  const replies = await generate({ turn, context });
  if (!Array.isArray(replies) || replies.length < 1 || replies.length > 3 ||
      replies.some((reply) => typeof reply !== "string" || !reply.trim() || reply.length > 10000)) {
    throw new Error("El generador debe devolver entre uno y tres textos válidos");
  }
  if (!live) return { status: "preview", conversationId, replies };
  const sends = [];
  for (const [index, reply] of replies.entries()) {
    const result = await backend.send(conversationId, turn.turnId, index, reply);
    sends.push(result.status);
    if (result.status === "cancelled") break;
  }
  return { status: sends.at(-1) === "cancelled" ? "cancelled" : "sent", conversationId, sends };
}
