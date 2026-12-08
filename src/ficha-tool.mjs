import { tool } from "ai";
import { z } from "zod";

const campos = ["nombre", "operacion", "tipo_propiedad", "ciudad", "zonas", "dormitorios_min",
  "presupuesto_min", "presupuesto_max", "moneda", "forma_de_pago", "urgencia",
  "requisitos", "propiedades_interes", "estado_conversacion", "proximo_paso_sugerido"];

export function createFichaTool(backend, conversationId, turn, onSaved) {
  return tool({
    description: "Actualizá la ficha con cambios explícitos de los mensajes actuales del lead. " +
      "Para cada campo copiá una cita textual y el ID del mensaje que la contiene. " +
      "Omití datos desconocidos o sin cambios. Usá null solo cuando el lead retire expresamente ese criterio. " +
      "Operación: comprar, alquilar, vender, tasar o consulta. Moneda: ARS o USD. Presupuestos y dormitorios mínimos: números. " +
      "Tipos, zonas, requisitos y propiedades de interés: listas completas vigentes, conservando lo anterior que siga válido. " +
      "Tipos de catálogo: monoambiente, departamento, casa, duplex, quinta, local_comercial, oficina, galpon, estacionamiento, terreno u otro. " +
      "Registrá un próximo paso si lo pidió o acordó el lead. Una propiedad del catálogo solo cuenta como interés si el lead lo expresó. " +
      "Si no agregó información, devolvé cambios vacíos.",
    inputSchema: z.object({ cambios: z.array(z.object({
      campo: z.enum(campos),
      valor: z.union([z.string(), z.number(), z.array(z.string()), z.null()]),
      mensaje_proveedor_id: z.string(),
      cita: z.string()
    }).strict()).max(40) }).strict(),
    execute: async ({ cambios }) => {
      const salida = await backend.saveFicha(conversationId, turn.turnId, cambios);
      onSaved();
      return salida;
    }
  });
}
