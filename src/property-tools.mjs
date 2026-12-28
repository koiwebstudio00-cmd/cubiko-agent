import { tool } from "ai";
import { z } from "zod";

const mayuscula = (texto) => texto[0].toUpperCase() + texto.slice(1);
const plazo = (p) => p.plazo_otro ?? p.plazo_contrato;
const ajuste = (p) => p.ajuste_otro ?? p.ajuste;

/** Lo que ve el modelo en un listado. El resto de la ficha se pide con ver_propiedad. */
function resumida(p) {
  return {
    id: p.id, slug: p.slug, titulo: p.titulo, operacion: p.operacion, tipo: p.tipo, estado: p.estado,
    precio: p.precio_consulta, moneda: p.moneda_consulta, ciudad: p.ciudad, zona: p.zona, direccion: p.direccion,
    dormitorios: p.dormitorios, ambientes: p.ambientes, banios: p.banios, sup_cubierta: p.sup_cubierta,
    mascotas: p.mascotas, amoblado: p.amoblado, expensas: p.expensas, requisitos: p.requisitos,
    cochera: p.cochera, disponibilidad: p.disponibilidad, disponible_desde: p.disponible_desde,
    ...(p.operacion !== "venta" && { garantia: p.garantia, deposito: p.deposito_detalle ?? p.deposito, acepta_ninos: p.acepta_ninos,
      plazo: plazo(p), ajuste: ajuste(p), indice: p.indice_otro ?? p.indice_ajuste }),
    ...(p.diferencias?.length && { diferencias: p.diferencias }),
    link_publico: p.link_publico
  };
}

/** Datos verificados que usa la revisión final, con el precio de la operación consultada. */
function verificada(p, operacion) {
  const alquiler = p.operacion === "ambos" && operacion === "alquiler";
  return { slug: p.slug?.toLowerCase(), zona: p.zona, estado: p.estado, link_publico: p.link_publico,
    precio: Number(p.precio_consulta ?? (alquiler ? p.precio_alquiler : p.precio)), moneda: p.moneda_consulta ?? (alquiler ? p.moneda_alquiler : p.moneda) };
}

const operacionDeFicha = (ficha) => ({ comprar: "venta", alquilar: "alquiler" })[ficha?.operacion];

/**
 * Herramientas sólo de lectura: la credencial del backend define la inmobiliaria.
 * `turno` aplica lo que ya se sabe del chat aunque el modelo no lo pida: tope,
 * zona escrita por la persona y propiedades que ya vio o descartó.
 */
export function createPropertyTools(backend, conversationId, { turno, registrar = () => {} } = {}) {
  // La memoria de la ficha vale para su operación, no para otra búsqueda del mismo lead.
  const topePara = (operacion) => {
    const propia = operacionDeFicha(turno?.ficha);
    return turno?.tope && (!operacion || !propia || propia === operacion) ? turno.tope : null;
  };
  function limites(filtros) {
    const { importe_pendiente: pendiente, sin_mascotas: sinMascotas, zona } = turno?.criterios ?? {};
    const tope = pendiente ? null : topePara(filtros.operacion);
    const pedido = pendiente ? undefined : filtros.precio_max;
    return {
      ...filtros,
      precio_min: pendiente ? undefined : filtros.precio_min,
      precio_max: tope ? Math.min(pedido > 0 ? pedido : tope.max, tope.max) : pedido,
      moneda: tope?.moneda ?? filtros.moneda,
      mascotas: sinMascotas ? undefined : filtros.mascotas,
      ...(zona && "zonas" in filtros && { zonas: [`Barrio ${mayuscula(zona)}`, `Zona ${mayuscula(zona)}`] })
    };
  }
  const excluidas = (pedidas = []) => turno?.reenvio_solicitado ? pedidas
    : [...new Set([...(turno?.descartados ?? []), ...pedidas, ...(turno?.enviados ?? [])])].filter((s) => /^[a-z0-9-]{1,200}$/.test(s)).slice(0, 50);
  /** Deja constancia de cada consulta, también de las que fallan. */
  const anotar = (herramienta, consultar) => async (entrada) => {
    try {
      const { salida, propiedades = [] } = await consultar(entrada);
      registrar({ herramienta, entrada, salida, propiedades: propiedades.map((p) => verificada(p, entrada.operacion ?? operacionDeFicha(turno?.ficha))) });
      return salida;
    } catch (error) {
      registrar({ herramienta, entrada, fallo: true });
      throw error;
    }
  };
  const omitidas = (slugs) => slugs.length && { ya_vistas_omitidas: slugs };

  return {
    buscar_propiedades: tool({
      description: "Buscar propiedades reales y ofrecibles. Necesita la operación y el tipo o uso. Conservá todos los requisitos confirmados y no cambies de zona sin permiso. " +
        "Para dormitorios exactos usá mínimo y máximo iguales. Usá presupuesto solo con su moneda confirmada y nunca compares ni conviertas monedas. " +
        "Para una dirección puntual usá identificar_propiedad y para un enlace pendiente ver_propiedad. Las ya enviadas y las descartadas se omiten solas. " +
        "En alternativas_mas_dormitorios puede haber más dormitorios y hasta un 10% por encima del tope: aclará la diferencia y no las presentes como coincidencias. " +
        "Una búsqueda vacía no confirma el estado de una unidad en particular.",
      inputSchema: z.object({
        q: z.string().max(200).optional().describe("Palabra complementaria, por ejemplo cochera. No repitas acá los otros filtros."),
        operacion: z.enum(["venta", "alquiler"]).optional().describe("Si la persona quiere comprar, venta."),
        tipo: z.enum(["departamento", "monoambiente", "casa", "duplex", "quinta", "local_comercial", "oficina", "galpon", "estacionamiento", "terreno", "otro"]).optional()
          .describe("Un PH es casa, un lote es terreno y una casa en country es quinta."),
        ciudad: z.string().max(100).optional().describe("Localidad. Si acepta dos localidades, hacé dos búsquedas."),
        zonas: z.array(z.string().max(100)).max(10).optional().describe("Barrios o zonas de una misma localidad. Alcanza con que coincida uno. Usá los nombres del catálogo."),
        mascotas: z.enum(["se_permiten", "no_se_permiten", "sin_especificar", "a_convenir"]).optional().describe("Solo si necesita que acepten su mascota: se_permiten."),
        amoblado: z.enum(["amoblado", "sin_amoblar", "semiamoblado", "sin_especificar"]).optional(),
        precio_min: z.number().min(0).optional(),
        precio_max: z.number().min(0).optional(),
        moneda: z.enum(["ARS", "USD"]).optional(),
        dormitorios_min: z.number().int().min(0).optional(),
        dormitorios_max: z.number().int().min(0).optional(),
        ambientes_exactos: z.number().int().min(0).optional().describe("Ambientes y dormitorios son distintos."),
        excluir_slugs: z.array(z.string().max(200)).max(30).optional(),
        orden: z.enum(["relevance", "recent", "price-asc", "price-desc"]).optional().describe("Dejalo vacío salvo que pida lo último, lo más barato o lo más caro.")
      }).strict(),
      execute: anotar("buscar_propiedades", async ({ orden, excluir_slugs, ...pedido }) => {
        const filtros = limites({ zonas: undefined, ...pedido });
        if ((filtros.precio_max ?? filtros.precio_min) !== undefined && !filtros.moneda)
          return { salida: { error: "Confirmá la moneda antes de filtrar por presupuesto." } };
        const slugs = excluidas(excluir_slugs);
        const r = await backend.searchProperties({ ...filtros, zonas: filtros.zonas?.length ? filtros.zonas.join(",") : undefined,
          sort: orden, excluir_slugs: slugs.length ? slugs.join(",") : undefined, limit: "5", ...(conversationId && { conversacion_id: conversationId }) });
        const alternativas = r.alternativas_mas_dormitorios ?? [];
        return { propiedades: [...r.data, ...alternativas], salida: {
          data: r.data.map(resumida), total: r.meta.total, filtros_aplicados: r.meta.filtros_aplicados, advertencias: r.meta.advertencias,
          ...(alternativas.length && { alternativas_mas_dormitorios: alternativas.map(resumida) }), ...omitidas(slugs) } };
      })
    }),
    buscar_similares: tool({
      description: "Buscar propiedades parecidas a una que la persona consultó, cuando pide alternativas o esa ya no está disponible. " +
        "Usá su slug o ID real. Cada resultado trae sus diferencias: contalas. Si cambió el tipo, los dormitorios o la zona, usá buscar_propiedades.",
      inputSchema: z.object({
        idOrSlug: z.string().trim().min(1).max(200),
        operacion: z.enum(["venta", "alquiler"]).optional(),
        precio_max: z.number().min(0).optional().describe("Solo si la persona dio un tope, en la moneda de esa propiedad."),
        mascotas: z.enum(["se_permiten"]).optional()
      }).strict(),
      execute: anotar("buscar_similares", async ({ idOrSlug, ...pedido }) => {
        const { moneda, ...filtros } = limites(pedido);
        const slugs = excluidas();
        const r = await backend.similarProperties(idOrSlug, { ...filtros, precio_min: undefined, moneda: topePara(pedido.operacion) ? moneda : undefined,
          excluir_slugs: slugs.length ? slugs.join(",") : undefined, limit: "5", ...(conversationId && { conversacion_id: conversationId }) });
        return { propiedades: r.data, salida: { data: r.data.map(resumida), total: r.meta.total, referencia: r.meta.referencia, ...omitidas(slugs) } };
      })
    }),
    identificar_propiedad: tool({
      description: "Identificar una propiedad puntual por dirección con altura, título, slug, ID o enlace de la web de la inmobiliaria. " +
        "Solo identificada confirma la unidad; ambigua requiere aclaración y no se elige por orden. Nunca reemplaces una altura por otra parecida. " +
        "Si viene disponible=false, informá solo su estado. No abre publicaciones de redes. Omitila si la persona retoma una gestión con el equipo.",
      inputSchema: z.object({ referencia: z.string().trim().min(1).max(500)
        .describe("Si hay dirección, solo calle y altura, sin piso ni unidad. Conservá «al 600» si es aproximada.") }).strict(),
      execute: anotar("identificar_propiedad", async ({ referencia }) => {
        const salida = await backend.identifyProperty(referencia);
        return { salida, propiedades: [salida.propiedad, ...(salida.candidatos ?? [])].filter((p) => p?.slug) };
      })
    }),
    ver_propiedad: tool({
      description: "Consultar los detalles y el estado actual de una propiedad cuyo slug o ID real ya se conoce, por ejemplo para retomarla o mandar su enlace. " +
        "Si viene disponible=false, informá solo su estado y ofrecé parecidas si sigue buscando.",
      inputSchema: z.object({ idOrSlug: z.string().trim().min(1).max(200) }).strict(),
      execute: anotar("ver_propiedad", async ({ idOrSlug }) => {
        const salida = await backend.getProperty(idOrSlug);
        return { salida, propiedades: [salida.property].filter((p) => p?.slug) };
      })
    })
  };
}
