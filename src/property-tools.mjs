import { tool } from "ai";
import { z } from "zod";

/** Herramientas sólo de lectura: la API key del backend define el tenant. */
export function createPropertyTools(backend, conversationId) {
  return {
    buscar_propiedades: tool({
      description: "Buscar hasta cinco propiedades reales. Usar filtros confirmados por la persona. Nunca inventar disponibilidad ni comparar monedas distintas.",
      inputSchema: z.object({
        operacion: z.enum(["venta", "alquiler"]).optional(),
        tipo: z.string().max(50).optional(),
        ciudad: z.string().max(100).optional(),
        zona: z.string().max(100).optional(),
        precio_max: z.number().min(0).optional(),
        moneda: z.enum(["ARS", "USD"]).optional(),
        dormitorios_min: z.number().int().min(0).optional()
      }).strict(),
      execute: async (filters) => {
        if (filters.precio_max !== undefined && !filters.moneda) {
          return { error: "Confirmá la moneda antes de filtrar por presupuesto." };
        }
        const result = await backend.searchProperties({ ...filters, limit: "5", ...(conversationId && { conversacion_id: conversationId }) });
        return { data: result.data.map((property) => ({
          id: property.id, slug: property.slug, titulo: property.titulo,
          operacion: property.operacion, tipo: property.tipo, estado: property.estado,
          precio: property.precio_consulta, moneda: property.moneda_consulta,
          ciudad: property.ciudad, zona: property.zona, dormitorios: property.dormitorios,
          link_publico: property.link_publico
        })), total: result.meta.total, advertencias: result.meta.advertencias };
      }
    }),
    identificar_propiedad: tool({
      description: "Identificar una propiedad mencionada por dirección, enlace, título, slug o ID. Un resultado ambiguo requiere aclaración.",
      inputSchema: z.object({ referencia: z.string().trim().min(1).max(500) }).strict(),
      execute: async ({ referencia }) => backend.identifyProperty(referencia)
    }),
    ver_propiedad: tool({
      description: "Consultar detalles y estado actual de una propiedad cuyo slug o ID real ya se conoce.",
      inputSchema: z.object({ idOrSlug: z.string().trim().min(1).max(200) }).strict(),
      execute: async ({ idOrSlug }) => backend.getProperty(idOrSlug)
    })
  };
}
