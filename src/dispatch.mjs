/** Transporte del futuro motor en código: Zernio sólo se invoca desde backend. */
export async function dispatchReply({
  apiBaseUrl,
  apiKey,
  serviceToken,
  conversationId,
  turnId,
  index,
  content,
  handoffId,
  fetchImpl = fetch
}) {
  if (!/^https?:\/\//.test(apiBaseUrl)) throw new Error("apiBaseUrl inválida");
  if (Boolean(apiKey) === Boolean(serviceToken)) throw new Error("Falta una credencial única del agente");
  if (!conversationId) throw new Error("Falta la conversación");
  if (!/^[0-9a-f]{64}$/.test(turnId)) throw new Error("turnId inválido");
  if (!Number.isInteger(index) || index < 0 || index > 2) throw new Error("Índice de respuesta inválido");
  if (typeof content !== "string" || !content.trim()) throw new Error("Respuesta vacía");

  const url = new URL(`/v1/agent/conversations/${encodeURIComponent(conversationId)}/send`, apiBaseUrl);
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(apiKey
      ? { "X-Api-Key": apiKey } : { "X-Agent-Service-Token": serviceToken }) },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      operation_key: `reply:${turnId}:${index}`,
      contenido: content.trim(),
      ...(handoffId ? { handoff_id: handoffId } : {})
    })
  });
  const body = await response.json();
  if (response.status === 409 && body.status === "cancelled") return body;
  if (!response.ok) throw new Error(`El despacho del agente respondió ${response.status}`);
  if (body.status !== "sent" && body.status !== "replayed") {
    throw new Error("El despacho devolvió un estado inesperado");
  }
  return body;
}
