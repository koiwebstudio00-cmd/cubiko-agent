// These pure functions are embedded in n8n and exercised without sending messages.
export function prepareZernioResponse(result, conversationId) {
  function payloadOf(value, depth = 0) {
    if (depth > 5) return null;
    if (typeof value === "string") {
      try { return payloadOf(JSON.parse(value), depth + 1); } catch { return null; }
    }
    if (!value || typeof value !== "object") return null;
    if (Array.isArray(value)) return value.length === 1 ? payloadOf(value[0], depth + 1) : null;
    if (value.error || value.isError === true) return null;
    if (value.handoff && value.conversation) return value;
    if (value.type === "text" && typeof value.text === "string") return payloadOf(value.text, depth + 1);
    if (Array.isArray(value.content)) return payloadOf(value.content, depth + 1);
    return null;
  }

  const steps = Array.isArray(result.intermediateSteps) ? result.intermediateSteps : [];
  const attempts = steps.filter((step) => step.action?.tool === "derivar_a_vendedor");
  if (attempts.length) {
    const attempt = attempts.at(-1);
    const payload = payloadOf(attempt.observation);
    let input = attempt.action.toolInput;
    if (typeof input === "string") {
      try { input = JSON.parse(input); } catch { input = null; }
    }
    const reason = input?.motivo;
    const propertyNotice = "Te deriv\u00e9 con un agente de ventas para que tome tu consulta";
    let notice = "Te deriv\u00e9 al equipo de ventas. Un agente de ventas se va a comunicar con vos por ac\u00e1 para brindarte una mejor atenci\u00f3n.";
    if (reason === "visita") notice = "Bien, un agente de ventas se va a comunicar con vos para que coordinen mejor";
    else if (reason === "tasacion") notice = "Bien, te voy a derivar con un agente especializado";
    // Property identification shares the API reason with other out-of-scope cases.
    // Accept only this approved wording, never arbitrary model text after a handoff.
    else if (reason === "fuera_de_alcance" && String(result.output ?? "").trim() === propertyNotice) notice = propertyNotice;
    const success = typeof conversationId === "string" && conversationId.length > 0 &&
      typeof payload?.handoff?.id === "string" && payload.handoff.id.length > 0 &&
      payload.handoff.resultado === "pendiente" &&
      payload.conversation.id === conversationId &&
      payload.conversation.estado === "esperando_humano" &&
      payload.conversation.bot_activo === false;
    return [{ json: {
      texto: success
        ? notice
        : "No pude confirmar el pase al equipo de ventas. Por favor, volv\u00e9 a intentarlo en un momento.",
      indice: 0,
      conversation_id: conversationId,
      handoff_id: success ? payload.handoff.id : null
    } }];
  }

  const parts = String(result.output ?? "").split("|||").map((text) => text.trim()).filter(Boolean).slice(0, 3);
  if (!parts.length) parts.push("...");
  return parts.map((texto, indice) => ({ json: { texto, indice, conversation_id: conversationId, handoff_id: null } }));
}

export function canSendZernioResponse(context, message) {
  const conversation = context?.conversation;
  if (!conversation || !message?.conversation_id || conversation.id !== message.conversation_id) return false;
  if (message.handoff_id) {
    // Only the acknowledgement of this turn's successful handoff may pass.
    // Business App messages (including absence notices) still switch to humano.
    return conversation.estado === "esperando_humano" && conversation.bot_activo === false;
  }
  return conversation.estado === "bot" && conversation.bot_activo === true;
}

export const ZERNIO_RESPONSE_CODE =
  `return (${prepareZernioResponse.toString()})($json, $('abrir_conversacion').first().json.conversation.id);`;

export const ZERNIO_SEND_CONDITION =
  `={{ (${canSendZernioResponse.toString()})($json, $('partir_respuesta').item.json) }}`;
