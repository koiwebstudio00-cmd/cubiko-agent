import { tool } from "ai";
import { z } from "zod";

const reasons = ["visita", "reserva", "tasacion", "pedido_humano", "fuera_de_alcance"];

export function handoffNotice(reason) {
  if (reason === "visita") return "Bien, un agente de ventas se va a comunicar con vos para coordinar la visita.";
  if (reason === "tasacion") return "Bien, te voy a derivar con un agente especializado.";
  return "Te derivé al equipo de ventas. Una persona se va a comunicar con vos por acá para ayudarte.";
}

/** Sólo se expone al modelo en ejecución real; la vista previa es de lectura. */
export function createHandoffTool(backend, conversationId, turnId, onSuccess) {
  return tool({
    description: "Derivar a una persona por visita, reserva, tasación, pedido humano o caso fuera de alcance. Usar una sola vez y no anunciar éxito hasta confirmar el resultado.",
    inputSchema: z.object({ motivo: z.enum(reasons) }).strict(),
    execute: async ({ motivo }) => {
      const result = await backend.handoff(conversationId, turnId, motivo);
      if(result?.en_espera===true && result.conversation?.id===conversationId && result.conversation.estado==="esperando_humano" && result.conversation.bot_activo===false) {
        onSuccess({ enEspera:true, motivo }); return {en_espera:true,motivo};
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
