import { confirmaAlta } from "./revision.mjs";
import { dispatchReply } from "./dispatch.mjs";
import { createTextGenerator } from "./generator.mjs";
import { handoffNotice } from "./handoff-tool.mjs";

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
  if (!UUID.test(tenantId) || !UUID.test(channelAccountId) || !TURN.test(turnId) || !["whatsapp","instagram","web"].includes(input.canal)) {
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
  return { tenantId, canal: input.canal, channelAccountId, providerConversationId, turnId, contactId,
    name: typeof name === "string" ? name.slice(0, 200) : undefined, messages };
}

const consulta = (filtros) => new URLSearchParams(Object.entries(filtros)
  .filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])).toString();

export function createBackendClient({ apiBaseUrl, apiKey, serviceToken, fetchImpl = fetch }) {
  if (!/^https?:\/\//.test(apiBaseUrl) || Boolean(apiKey) === Boolean(serviceToken)) {
    throw new Error("Backend del agente sin configurar");
  }
  const authHeaders = apiKey ? { "X-Api-Key": apiKey } : { "X-Agent-Service-Token": serviceToken };
  async function request(path, method = "GET", body, notFoundAsNull = false) {
    const response = await fetchImpl(new URL(path, apiBaseUrl), {
      method,
      headers: { ...authHeaders, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10000)
    });
    if (notFoundAsNull && response.status === 404) return null;
    if (!response.ok) throw new Error(`Backend del agente respondió ${response.status} en ${method} ${path}`);
    return response.json();
  }
  return {
    open: (turn) => request("/v1/agent/conversations", "POST", {
      canal: turn.canal, canal_ref: turn.contactId, nombre: turn.name,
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
    otraBusqueda: (id,turnId,input) => request(`/v1/agent/conversations/${encodeURIComponent(id)}/busqueda`,"POST",{turn_id:turnId,...input}),
    saveFicha: (conversationId, turnId, cambios, reacciones) => request(
      `/v1/agent/conversations/${encodeURIComponent(conversationId)}/ficha`,
      "POST", { turn_id: turnId, cambios, reacciones }
    ),
    registrarPedido: (conversationId, turnId, pedido) => request(
      `/v1/agent/conversations/${encodeURIComponent(conversationId)}/pedido-alquiler`,
      "POST", { turn_id: turnId, ...pedido }
    ),
    searchProperties: (filters) => request(`/v1/agent/properties?${consulta(filters)}`),
    identifyProperty: (reference) => request(`/v1/agent/properties/identify?${consulta({ referencia: reference, direccion_estricta: true })}`),
    similarProperties: (idOrSlug, filters) => request(`/v1/agent/properties/${encodeURIComponent(idOrSlug)}/similares?${consulta(filters)}`),
    getProperty: (idOrSlug) => request(`/v1/agent/properties/${encodeURIComponent(idOrSlug)}`),
    textosDelTurno: (id,turnId,textos,version) => request(`/v1/agent/conversations/${encodeURIComponent(id)}/turnos/${turnId}`,"PUT",{textos,version}),
    handoff: (conversationId, turnId, motivo, resumen) => request(
      `/v1/agent/conversations/${encodeURIComponent(conversationId)}/handoff`,
      "POST", { motivo, resumen, operation_key: `handoff:${turnId}` }
    ),
    handoffStatus: (conversationId, turnId) => request(
      `/v1/agent/conversations/${encodeURIComponent(conversationId)}/handoff?${new URLSearchParams({ operation_key: `handoff:${turnId}` })}`,
      "GET", undefined, true
    ),
    send: (conversationId, turnId, index, content, handoffId) => dispatchReply({
      apiBaseUrl, apiKey, serviceToken, conversationId, turnId, index, content, handoffId, fetchImpl
    })
  };
}

/** `generate` recibe el contexto del tenant y devuelve 1 a 3 textos. */
export async function runTurn({ envelope, expectedTenantId, backend, generate, generatorFactory = createTextGenerator, live = false, onUso }) {
  const turn = normalizeEnvelope(envelope);
  if (turn.tenantId !== expectedTenantId) throw new Error("El tenant del turno no coincide con la credencial");
  const persisted = envelope.conversation_id;
  if (persisted !== undefined && (typeof persisted !== "string" || !UUID.test(persisted))) throw new Error("conversation_id inválido");
  const conversationId = persisted ?? required((await backend.open(turn))?.conversation?.id, "conversation.id", 36);
  if (!persisted) await backend.register(conversationId, turn);
  const context = await backend.context(conversationId);
  if (context?.conversation?.id !== conversationId) throw new Error("Contexto de otra conversación");
  if (persisted && ((context.conversation.canal && context.conversation.canal !== turn.canal) || context.conversation.channel_account_id !== turn.channelAccountId ||
      context.conversation.provider_conversation_id !== turn.providerConversationId)) throw new Error("Contexto de otro hilo");
  if (!context.conversation.bot_activo) {
    if (live && context.conversation.estado === "esperando_humano") {
      const previous = await backend.handoffStatus(conversationId, turn.turnId);
      if (previous?.handoff?.resultado === "pendiente" && UUID.test(previous.handoff.id) &&
          previous.conversation?.id === conversationId &&
          previous.conversation.estado === "esperando_humano" && previous.conversation.bot_activo === false) {
        const reply = handoffNotice(previous.handoff.motivo, { quien: context.configuracion_inicial?.quien_atiende });
        const sent = await backend.send(conversationId, turn.turnId, 0, reply, previous.handoff.id);
        return { status: sent.status === "cancelled" ? "inactive" : "handoff_sent",
          conversationId, sends: [sent.status], handoffId: previous.handoff.id };
      }
    }
    return { status: "inactive", conversationId };
  }
  const durable = live && context.respuesta_durable && backend.textosDelTurno;
  const anterior = durable ? await backend.textosDelTurno(conversationId, turn.turnId) : null;
  const guardados = anterior?.textos;
  // No despachar una confirmación de una versión anterior sin evidencia de este turno.
  if (guardados?.some(confirmaAlta) && !anterior.pedido_confirmado)
    return { status: "cancelled", conversationId, sends: [] };
  let version;
  if (!generate && !guardados) {
    const settings = context.configuracion_inicial ? {enabled:true,config:context.configuracion_inicial,version:context.version_inicial} : await backend.config();
    if (!settings?.enabled) throw new Error("El agente de la inmobiliaria está apagado");
    version = settings.version;
    generate = generatorFactory({ ...settings.config, inmobiliaria: (settings.inmobiliaria ?? context.inmobiliaria)?.nombre, backend, onUso });
  }
  const generated = guardados ?? await generate({ turn, context, conversationId, live });
  if (live && generated?.enEspera) return {status:"waiting_for_seller",conversationId,sends:[]};
  const replies = Array.isArray(generated) ? generated : generated?.replies;
  const handoffId = Array.isArray(generated) ? undefined : generated?.handoffId;
  if (!Array.isArray(replies) || replies.length < 1 || replies.length > 3 ||
      replies.some((reply) => typeof reply !== "string" || !reply.trim() || reply.length > 10000)) {
    throw new Error("El generador debe devolver entre uno y tres textos válidos");
  }
  if (handoffId && (!live || !UUID.test(handoffId) || replies.length !== 1)) {
    throw new Error("Confirmación de derivación inválida");
  }
  if (!live) return { status: "preview", conversationId, replies };
  const definitivos = durable && !guardados && !handoffId ? (await backend.textosDelTurno(conversationId,turn.turnId,replies,version)).textos : replies;
  if (!definitivos?.length) return { status: "cancelled", conversationId, sends: [] };
  const sends = [];
  for (const [index, reply] of definitivos.entries()) {
    const result = await backend.send(conversationId, turn.turnId, index, reply,
      ...(handoffId ? [handoffId] : []));
    sends.push(result.status);
    if (result.status === "cancelled") break;
  }
  return { status: sends.at(-1) === "cancelled" ? "cancelled" : "sent", conversationId, sends,
    ...(handoffId ? { handoffId } : {}) };
}
