// Modelos de OpenAI que usa el servicio. OpenAI los apaga con fecha anunciada y desde
// ese día rechaza los pedidos, así que al iniciar se comprueba que sigan disponibles.
export const modelos = {
  martina: () => process.env.OPENAI_MODEL || "gpt-5.4-mini",
  contratos: () => process.env.OPENAI_CONTRACT_MODEL || "gpt-5.4",
  audios: () => process.env.OPENAI_TRANSCRIPTION_MODEL || "gpt-4o-mini-transcribe"
};

/** Problemas con la clave o los modelos. No consume: solo consulta sus fichas. */
export async function revisarModelos({ pedir = fetch, clave = process.env.OPENAI_API_KEY } = {}) {
  if (!clave) return ["Falta OPENAI_API_KEY."];
  const avisos = [];
  for (const id of new Set(Object.values(modelos).map((modelo) => modelo()))) {
    let res, datos;
    try {
      res = await pedir(`https://api.openai.com/v1/models/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${clave}` }, signal: AbortSignal.timeout(10_000) });
      datos = await res.json();
    } catch { return ["No se pudo consultar a OpenAI."]; }
    if (res.status === 401) return ["OpenAI rechazó OPENAI_API_KEY."];
    if (datos?.error?.code === "model_not_found") avisos.push(`El modelo ${id} no existe, fue retirado o esta clave no lo tiene habilitado.`);
    const fin = datos?.shutdown_date;
    if (fin) avisos.push(`OpenAI apaga el modelo ${id} el ${typeof fin === "number" ? new Date(fin * 1000).toISOString().slice(0, 10) : fin}.`);
  }
  return avisos;
}
