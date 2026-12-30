import { tool } from "ai";
import { z } from "zod";

/** Reglas para quien ya alquila o tiene una propiedad administrada. */
export const REGLAS_ALQUILERES = `
Este chat también lo usan inquilinos y propietarios de la inmobiliaria. Si el mensaje trata de un alquiler que ya tienen (un arreglo, una queja, un pago, el contrato, una liquidación), no les ofrezcas propiedades ni lo registres como búsqueda.
- Hacé una llamada a registrar_pedido_alquiler por cada trabajo. Indicá mensaje_id y copiá en fragmento la frase exacta de ese trabajo. Si el mensaje trae dos, usá dos fragmentos diferentes. Si no podés separarlos, pedí precisión.
- Anotá el pedido con registrar_pedido_alquiler. Usá "reclamo" para quejas y problemas, "reparacion" para roturas y arreglos, "consulta" para preguntas y "otro" para lo demás. Si falta lo básico para entender el problema, hacé una sola pregunta antes de anotarlo.
- Si manda una foto o un archivo de lo que pasa, usalo para el detalle. Un comprobante de pago se anota como consulta: decí que el equipo lo va a revisar y no confirmes que el pago esté acreditado.
- Solo decí que quedó anotado si la herramienta lo confirmó. Contalo con naturalidad, como una persona del equipo que toma nota y avisa. No prometas plazos, visitas ni soluciones, y no menciones prioridades, tareas ni códigos.
- No informes importes, deudas, vencimientos, datos del contrato ni datos de la otra parte: anotá la consulta para que responda el equipo.
- No vuelvas a anotar un pedido que ya figura en la lista. Si preguntan por él: "pendiente" es que el equipo todavía no lo empezó, "en_curso" que lo está viendo, "completada" que se marcó como resuelto y "cancelada" que se cerró. Si agregan algo nuevo e importante, anotalo como otro pedido.
- Si no reconocés el teléfono, pedí nombre y dirección de la propiedad. No confirmes ni niegues si alguien es inquilino o propietario.
- Ante un peligro inmediato (olor a gas, fuego, riesgo eléctrico, una persona en riesgo), decile primero que se ponga a salvo y llame a emergencias, y anotá el reclamo.`;

/** Lo que va al modelo: contactos reconocidos por su teléfono y pedidos ya anotados. */
export function contextoDeAlquileres({ contactos = [], pedidos = [] }) {
  return [
    contactos.length
      ? `Alquileres de quien escribe, reconocido por su teléfono (datos): ${JSON.stringify(contactos)}`
      : "El teléfono de quien escribe no figura en ningún alquiler administrado.",
    ...(pedidos.length ? [`Pedidos de alquiler ya anotados en este chat (datos): ${JSON.stringify(pedidos)}`] : [])
  ].join("\n");
}

/** Sólo se expone al modelo en ejecución real; la vista previa no escribe. */
export function createPedidoTool(backend, conversationId, turn, resultados) {
  return tool({
    description: "Anotar para el equipo un pedido de un inquilino o propietario sobre un alquiler que ya tiene. No usar para quien busca comprar o alquilar. Una vez por cada pedido distinto.",
    inputSchema: z.object({
      mensaje_id: z.string().nullish().describe("ID exacto del mensaje del turno que origina el pedido."),
      fragmento: z.string().nullish().describe("Cita literal completa de ese pedido, sin incluir los demás trabajos. Repetí la misma cita si reintentás."),
      tipo: z.enum(["consulta", "reclamo", "reparacion", "otro"]),
      titulo: z.string().trim().min(3).max(100).describe("El pedido en pocas palabras, sin nombres ni teléfonos."),
      detalle: z.string().trim().min(3).max(2000).describe("Lo que contó la persona, sin agregar nada: qué pasa, desde cuándo y dónde."),
      contrato_id: z.string().uuid().nullable().describe("El contrato_id del alquiler al que se refiere, si figura en los datos. Si no, null."),
      nombre: z.string().trim().min(2).max(120).nullable().describe("Solo si el teléfono no está reconocido: el nombre que dio. Si no, null."),
      direccion: z.string().trim().min(3).max(200).nullable().describe("Solo si el teléfono no está reconocido: la dirección que dio. Si no, null.")
    }).strict(),
    execute: async (input) => {
      const { mensaje_id, fragmento, ...pedido } = input;
      const entrada = mensaje_id ? turn.messages.find(m => m.id === mensaje_id)
        : turn.messages.length === 1 ? turn.messages[0] : null;
      const cita = (fragmento ?? entrada?.content ?? "").trim();
      const clave = JSON.stringify([entrada?.id, cita]);
      const previo = resultados.get(clave);
      // El modelo puede emitir varias llamadas a la vez. La misma cita solo
      // acredita el trabajo que se guardó primero, aunque se reformule el título.
      if (previo?.enCurso) await previo.enCurso;
      if (previo?.guardado) {
        if (previo.detalle === pedido.detalle && previo.contrato === pedido.contrato_id && previo.tipo === pedido.tipo)
          return { registrado: true };
        resultados.set(clave + ":ambiguo", { guardado: false });
        return { registrado: false, indicacion: "Usá una cita distinta para cada trabajo." };
      }
      const estado = { guardado: false, titulo: pedido.titulo, detalle: pedido.detalle, contrato: pedido.contrato_id, tipo: pedido.tipo };
      resultados.set(clave, estado);
      if (!entrada || !cita || !entrada.content.includes(cita) || entrada.content.indexOf(cita) !== entrada.content.lastIndexOf(cita)) {
        return { registrado: false, indicacion: "Identificá el mensaje y la cita exacta del pedido, o pedí una aclaración." };
      }
      const datos = Object.fromEntries(Object.entries(pedido).filter(([, valor]) => valor !== null));
      estado.enCurso = backend.registrarPedido(conversationId, turn.turnId, {
        ...datos, origen: { mensaje_id: entrada.id, fragmento: cita }
      });
      let result;
      try { result = await estado.enCurso; }
      finally { delete estado.enCurso; }
      if (result?.registrado === true) { estado.guardado = true; return { registrado: true }; }
      if (result?.motivo === "elegir_propiedad")
        return { registrado: false, indicacion: "Tiene más de un alquiler. Preguntale por cuál propiedad es.",
          opciones: (result.opciones ?? []).map(({ contrato_id, propiedad, direccion, rol }) => ({ contrato_id, propiedad, direccion, rol })) };
      if (result?.motivo === "faltan_datos")
        return { registrado: false, indicacion: "Pedile el nombre y la dirección de la propiedad para poder anotarlo." };
      throw new Error("El backend no confirmó el pedido");
    }
  });
}
