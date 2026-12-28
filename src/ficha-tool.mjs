import { tool } from "ai";
import { z } from "zod";

const campos = ["nombre", "operacion", "tipo_propiedad", "ciudad", "zonas", "dormitorios_min",
  "presupuesto_min", "presupuesto_max", "moneda", "forma_de_pago", "urgencia",
  "requisitos", "preferencias", "propiedades_interes", "estado_conversacion", "proximo_paso_sugerido"];

const cambio = z.object({
      campo: z.enum(campos),
      valor: z.union([z.string(), z.number(), z.array(z.string()), z.null()]),
      mensaje_proveedor_id: z.string(),
      cita: z.string()
    }).strict();

// El servidor vuelve a comprobar el turno, el remitente y la conversación.
function verificarFuentes(turn, cambios, reacciones = []) {
  const vistos = new Set();
  for (const dato of [...cambios, ...reacciones]) {
    const fuentes = turn.messages.filter(m => m.id === dato.mensaje_proveedor_id);
    if (fuentes.length !== 1 || !dato.cita.trim() || !fuentes[0].content.includes(dato.cita)) {
      throw new Error("Usá una cita literal y un único mensaje del turno actual.");
    }
    const clave = JSON.stringify([dato.mensaje_proveedor_id, dato.campo ?? dato.tipo, dato.referencia]);
    if (vistos.has(clave)) throw new Error("No repitas el mismo dato del mensaje.");
    vistos.add(clave);
  }
}

export function createFichaTool(backend, conversationId, turn, onSaved, conReacciones = false, importePendiente) {
  return tool({
    description: "Actualizá la ficha con cambios explícitos de los mensajes actuales del lead. " +
      "Para cada campo copiá una cita textual y el ID del mensaje que la contiene. " +
      "Omití datos desconocidos o sin cambios. Guardá en preferencias lo deseable y en requisitos lo indispensable. Usá null solo cuando el lead retire expresamente ese criterio. " +
      "Operación: comprar, alquilar, vender, tasar o consulta. Moneda: ARS o USD. Presupuestos y dormitorios mínimos: números. " +
      "Tipos, zonas, requisitos y propiedades de interés: listas completas vigentes, conservando lo anterior que siga válido. " +
      "Tipos de catálogo: monoambiente, departamento, casa, duplex, quinta, local_comercial, oficina, galpon, estacionamiento, terreno u otro. " +
      "Registrá un próximo paso si lo pidió o acordó el lead. Una propiedad del catálogo solo cuenta como interés si el lead lo expresó. " +
      "Si no agregó información, devolvé cambios vacíos." +
      (conReacciones ? " En reacciones registrá cada consulta, interés, descarte, pedido de visita o reconsideración explícita de una propiedad ofrecida. " +
        "Copiá la cita literal, su ID de mensaje y como referencia el título, slug, enlace u ordinal exacto que dijo (por ejemplo primera). " +
        "Usá referencia null solo si habla de la única propiedad compartida sin nombrarla. Si hay ambigüedad, preguntá. " +
        "Motivo es un fragmento literal de la cita o null. Una pregunta no revierte un descarte. Usá reconsideracion si pide volver a evaluar una descartada. " +
        "Si no hubo reacciones, enviá la lista vacía." : ""),
    inputSchema: z.object({ cambios: z.array(cambio).max(40),
      ...(conReacciones && { reacciones: z.array(z.object({
        tipo: z.enum(["consulta", "interes", "descarte", "solicitud_visita", "reconsideracion"]),
        mensaje_proveedor_id: z.string(), cita: z.string(), referencia: z.string().nullable(), motivo: z.string().nullable()
      }).strict()).max(12) })
    }).strict(),
    execute: async ({ cambios, reacciones }) => {
      verificarFuentes(turn, cambios, reacciones);
      // "Tengo 185" no dice si son miles: hasta que lo aclare no es un presupuesto.
      const claros = importePendiente ? cambios.filter(c => !/^presupuesto_/.test(c.campo) || c.valor === null) : cambios;
      const salida = await backend.saveFicha(conversationId, turn.turnId, claros, reacciones);
      onSaved(salida);
      return claros.length < cambios.length ? { ...salida, pendiente: "Falta confirmar el importe completo y su moneda antes de guardarlo." } : salida;
    }
  });
}

export function createBusquedaTool(backend, conversationId, turn) {
  return tool({
    description:"Creá o actualizá una búsqueda adicional cuando la persona tiene dos objetivos distintos. Usá el mismo nombre que aparece en el contexto para continuarla. Cada criterio requiere evidencia textual en este turno. Conservá la búsqueda principal del lead.",
    inputSchema:z.object({nombre:z.string().min(1).max(120),cambios:z.array(cambio).min(1).max(35)}).strict(),
    execute:async input=>{
      verificarFuentes(turn, input.cambios);
      return backend.otraBusqueda(conversationId,turn.turnId,input);
    }
  });
}
