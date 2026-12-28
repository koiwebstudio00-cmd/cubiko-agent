import { tool } from "ai";
import { z } from "zod";

const reasons = ["visita", "reserva", "tasacion", "pedido_humano", "fuera_de_alcance"];
const SIN_IDENTIFICAR = ["no_identificada", "ambigua"];

/** Búsqueda válida sin resultados. Devuelve sus filtros para comparar el reintento. */
function busquedaVacia(paso) {
  if (paso?.herramienta !== "buscar_propiedades" || paso.salida?.total !== 0) return null;
  const { operacion, tipo, moneda, precio_max, ciudad, zonas } = paso.salida.filtros_aplicados ?? {};
  return operacion && tipo ? JSON.stringify([operacion, tipo, moneda, precio_max, ciudad, zonas]) : null;
}

/**
 * Aviso fijo que acompaña un pase confirmado. `quien` es la persona que sigue la
 * charla, si la inmobiliaria la nombró. Solo lo que se consultó en este turno
 * permite decir que no hay opciones o que falta identificar la propiedad.
 */
export function handoffNotice(reason, { quien, pasos = [] } = {}) {
  const escribe = quien ? `${quien} te escribe` : "te escriben";
  if (reason === "visita") return `Dale, ${escribe} por acá para coordinar la visita.`;
  if (reason === "tasacion") return `Dale, ${escribe} por acá para hablar de tu propiedad.`;
  if (reason === "reserva") return `Dale, ${escribe} por acá para explicarte cómo avanzar.`;
  if (reason === "fuera_de_alcance") {
    const sigue = `${quien ?? "El equipo"} te escribe por acá`;
    const ultimo = pasos.at(-1);
    const vacia = busquedaVacia(ultimo);
    if (vacia && vacia === busquedaVacia(pasos.at(-2))) return `Por ahora no tengo opciones con esas condiciones. ${sigue} para ver alternativas.`;
    if (ultimo?.herramienta === "identificar_propiedad" && SIN_IDENTIFICAR.includes(ultimo.salida?.resultado)) {
      const pendientes = new Set(pasos.filter((p) => p.herramienta === "identificar_propiedad" && SIN_IDENTIFICAR.includes(p.salida?.resultado))
        .map((p) => p.entrada.referencia.trim().toLowerCase()));
      return pendientes.size > 1 ? `Me falta confirmar los datos de esas propiedades. ${sigue} para revisarlos.`
        : `Me falta confirmar cuál es la propiedad. ${sigue} para revisarlo.`;
    }
    if (ultimo?.fallo) return `No pude verificar los datos ahora. ${sigue} para confirmarlos.`;
  }
  return `Dale, ${escribe} por acá para seguir con tu consulta.`;
}

/** Sólo escribe en ejecución real. En la simulación `backend` es null: muestra el aviso y no deriva a nadie. */
export function createHandoffTool(backend, conversationId, turnId, onSuccess) {
  return tool({
    description: "Pasar la conversación a una persona del equipo por visita, reserva, tasación o venta de un inmueble propio, pedido de una persona o caso fuera de alcance. " +
      "Usar una sola vez, con lo que ya se sabe: no exige completar datos. No anunciar el pase hasta confirmar el resultado.",
    inputSchema: z.object({
      motivo: z.enum(reasons),
      pedido: z.string().trim().max(300).optional().describe("Qué pidió la persona y sobre qué propiedad, en tercera persona. Si ya había hablado con el equipo, decilo."),
      detalles: z.array(z.string().trim().min(1).max(300)).max(10).optional()
        .describe("Hechos que contó y sirven para atenderla: datos del inmueble que vende, condiciones, plazos, dudas sin resolver. Nada deducido."),
      proximo_paso: z.string().trim().max(300).optional().describe("Lo que conviene hacer o preguntar primero.")
    }).strict(),
    execute: async ({ motivo, pedido, detalles, proximo_paso }) => {
      if (!backend) { onSuccess({ simulado: true, motivo }); return { confirmado: true, motivo }; }
      const resumen = { ...(pedido && { estado_conversacion: pedido }), ...(detalles?.length && { detalles_importantes: detalles }),
        ...(proximo_paso && { proximo_paso_sugerido: proximo_paso }) };
      const result = await backend.handoff(conversationId, turnId, motivo, Object.keys(resumen).length ? resumen : undefined);
      if (result?.en_espera === true && result.conversation?.id === conversationId && result.conversation.estado === "esperando_humano" && result.conversation.bot_activo === false) {
        onSuccess({ enEspera: true, motivo }); return { en_espera: true, motivo };
      }
      const valid = result?.handoff?.resultado === "pendiente" &&
        typeof result.handoff.id === "string" &&
        result.conversation?.id === conversationId &&
        result.conversation.estado === "esperando_humano" &&
        result.conversation.bot_activo === false;
      if (!valid) throw new Error("El backend no confirmó la derivación");
      onSuccess({ id: result.handoff.id, motivo });
      return { confirmado: true, motivo };
    }
  });
}
