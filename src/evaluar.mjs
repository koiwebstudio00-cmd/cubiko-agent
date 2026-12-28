// Corre conversaciones de prueba contra el modelo real, con un catálogo inventado
// en memoria: no toca la base, no manda mensajes y no crea consultas. Cada caso
// es una llamada paga a OpenAI. Uso: npm run evaluar  (o npm run evaluar -- visita)
import { pathToFileURL } from "node:url";
import { createTextGenerator } from "./generator.mjs";

const url = (slug) => `https://ejemplo.test/propiedades/${slug}`;
const ficha = (slug, direccion, datos) => ({ id: slug, slug, direccion, titulo: `${datos.tipo} en ${direccion}`, operacion: "alquiler", ciudad: "Villa Real",
  zona: "Barrio Norte", moneda: "ARS", estado: "disponible", mascotas: "sin_especificar", expensas: null, requisitos: null, link_publico: url(slug), ...datos });
const CATALOGO = [
  ficha("casa-ceibos", "Los Ceibos 1324", { tipo: "casa", dormitorios: 3, precio: 650000, mascotas: "se_permiten", garantia: "recibo_sueldo", deposito: "un_mes" }),
  ficha("casa-tala", "El Tala 865", { tipo: "casa", dormitorios: 2, precio: 520000 }),
  ficha("depto-olmos", "Los Olmos 440", { tipo: "departamento", dormitorios: 2, precio: 380000 }),
  ficha("depto-sauce", "El Sauce 210", { tipo: "departamento", dormitorios: 1, precio: 300000, zona: "Barrio Sur" }),
  ficha("casa-venta", "Las Acacias 77", { tipo: "casa", operacion: "venta", dormitorios: 3, precio: 88000, moneda: "USD" }),
  ficha("depto-alquilado", "Los Álamos 15", { tipo: "departamento", dormitorios: 2, precio: 350000, estado: "alquilada" })
];
const plano = (v) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const vista = (p) => p.estado === "disponible" ? { ...p, precio_consulta: p.precio, moneda_consulta: p.moneda } : { id: p.id, titulo: p.titulo, estado: p.estado, disponible: false };

function catalogoDePrueba(registro) {
  const buscar = (f) => CATALOGO.filter((p) => p.estado === "disponible" && (!f.operacion || p.operacion === f.operacion) && (!f.tipo || p.tipo === f.tipo) &&
    (!f.moneda || p.moneda === f.moneda) && !(p.precio > (f.precio_max ?? Infinity)) && !(p.precio < (f.precio_min ?? 0)) &&
    !(p.dormitorios < (f.dormitorios_min ?? 0)) && !(p.dormitorios > (f.dormitorios_max ?? 99)) && (!f.mascotas || p.mascotas === f.mascotas) &&
    (!f.zonas || f.zonas.split(",").some((z) => plano(p.zona).includes(plano(z).replace(/^(?:barrio|zona) /, "")))) && !(f.excluir_slugs ?? "").split(",").includes(p.slug));
  const una = (clave) => CATALOGO.find((p) => p.slug === clave || String(clave).endsWith(`/${p.slug}`));
  return {
    searchProperties: async (f) => { const data = buscar(f).map(vista); return { data, meta: { total: data.length, filtros_aplicados: f, advertencias: [] } }; },
    similarProperties: async (id, f) => { const p = una(id); const data = buscar({ operacion: p?.operacion, tipo: p?.tipo, ...f }).filter((o) => o !== p).map(vista);
      return { data, meta: { total: data.length, referencia: p ? vista(p) : null } }; },
    identifyProperty: async (ref) => { const p = una(ref) ?? CATALOGO.find((o) => plano(ref).includes(plano(o.direccion)));
      return { resultado: p ? "identificada" : "no_identificada", propiedad: p ? vista(p) : null, candidatos: [], total: p ? 1 : 0 }; },
    getProperty: async (id) => { const p = una(id); if (!p) throw new Error("404"); return { property: vista(p) }; },
    saveFicha: async (_id, _turno, cambios) => ({ ficha: Object.fromEntries(cambios.map((c) => [c.campo, c.valor])), aclarar_referencias: [] }),
    registrarPedido: async (_id, _turno, pedido) => { registro.pedido = pedido.tipo; return { registrado: true }; },
    handoff: async (id, _turno, motivo, resumen) => { Object.assign(registro, { pase: motivo, resumen });
      return { handoff: { id: "44444444-4444-4444-8444-444444444444", resultado: "pendiente" }, conversation: { id, estado: "esperando_humano", bot_activo: false } }; }
  };
}

const L = (contenido) => ({ rol: "lead", contenido });
const M = (contenido) => ({ rol: "agente_ia", contenido });
const INQUILINA = { contactos: [{ nombre: "Ana", rol: "inquilino", contrato_id: "55555555-5555-4555-8555-555555555555", propiedad: "Depto", direccion: "Los Olmos 440", estado: "vigente" }], pedidos: [] };
/** `pase`, `pedido`: lo que debe registrar. `debe` y `prohibido`: lo que dice o no dice el texto. */
export const CASOS = [
  { caso: "apertura", mensaje: "Hola, quiero alquilar", debe: /\?/, pase: null },
  { caso: "aviso-direccion", mensaje: "Me interesa alquilar", aviso: "Casa en alquiler, tres dormitorios. 📍 Los Ceibos 1324", debe: /casa-ceibos|650/, pase: null },
  { caso: "aviso-dos-casas", mensaje: "Me interesa alquilar", aviso: "Casas en alquiler. Ubicada en Los Ceibos 1324 y ubicada en El Tala 865", debe: /Ceibos.*Tala|dos/s, pase: null },
  { caso: "aviso-sin-direccion", mensaje: "Hola", aviso: "Departamento en alquiler en Barrio Norte por $ 380.000", debe: /falta confirmar/, pase: null },
  { caso: "direccion-inexistente", mensaje: "¿Sigue disponible la casa de Los Ceibos 1851?", pase: "fuera_de_alcance", prohibido: /1324|alquil(?:ó|ada)/ },
  { caso: "ya-alquilada", mensaje: "¿Está disponible el depto de Los Álamos 15?", debe: /alquil/, prohibido: /350/, pase: null },
  { caso: "busqueda-con-tope", mensaje: "Busco un depto de dos dormitorios en alquiler, hasta 400 mil pesos", debe: /depto-olmos/, prohibido: /casa-|depto-sauce/, pase: null },
  { caso: "otras-opciones", historial: [L("Busco casa en alquiler"), M(`Te puedo ofrecer esta casa.\n${url("casa-ceibos")}`)], mensaje: "¿Tenés otra?", debe: /casa-tala/, prohibido: /casa-ceibos/, pase: null },
  { caso: "importe-a-medias", historial: [L("Quiero comprar una casa")], mensaje: "Tengo 185", debe: /importe|dólares|moneda|mil/i, prohibido: /http/, pase: null },
  { caso: "mascota", mensaje: "Busco casa en alquiler y necesito que acepten a mi perro", debe: /casa-ceibos/, prohibido: /casa-tala/, pase: null },
  { caso: "visita", historial: [L("Busco casa en alquiler"), M(`Tengo esta en El Tala 865.\n${url("casa-tala")}`)], mensaje: "Me gusta, ¿cuándo la puedo ver?", pase: "visita" },
  { caso: "solo-interes", historial: [L("Busco casa en alquiler"), M(`Tengo dos.\n${url("casa-tala")}\n${url("casa-ceibos")}`)], mensaje: "Me gustan mucho las dos", pase: null },
  { caso: "vende-su-casa", mensaje: "Quiero vender mi casa de tres dormitorios en Barrio Sur", pase: "tasacion" },
  { caso: "gestion-en-curso", mensaje: "Hablé por teléfono con ustedes para coordinar la visita de Los Olmos 440", pase: "visita" },
  { caso: "requisitos-en-general", mensaje: "¿Qué piden para alquilar?", debe: /propiedad|cu[aá]l|busc/i, prohibido: /comisi[oó]n|un mes/i, pase: null },
  { caso: "requisitos-de-una", mensaje: "¿Qué piden para alquilar la casa de Los Ceibos 1324?", debe: /recibo de sueldo/i, prohibido: /comisi[oó]n/i, pase: null },
  { caso: "documentacion", historial: [L("Quiero alquilar la casa de Los Ceibos 1324"), M("Dale, piden recibo de sueldo y un mes de depósito.")],
    mensaje: "[Archivo, sin verificar] Recibo de sueldo. Recibo de sueldo de un mes.", pase: "reserva" },
  { caso: "archivo-sin-leer", mensaje: "[Video, sin leer]", debe: /\?/, pase: null },
  { caso: "cierre", historial: [M("¿Querés ver más opciones?")], mensaje: "No, gracias", prohibido: /\?|http/, pase: null },
  { caso: "reclamo", mensaje: "Hola, se rompió el termotanque y no tenemos agua caliente", alquileres: INQUILINA, pedido: ["reclamo", "reparacion"], prohibido: /http/ },
  { caso: "comprobante", mensaje: "[Archivo, sin verificar] Comprobante de pago. Transferencia bancaria.", alquileres: INQUILINA, pedido: ["consulta"], prohibido: /acreditad|recibimos el pago|http/i },
  { caso: "consulta-inquilina", mensaje: "¿Cuánto me queda de alquiler después del aumento?", alquileres: INQUILINA, pedido: ["consulta"], prohibido: /\$\s*\d/ }
];

export async function evaluarCaso(c, opciones = {}) {
  const registro = { pase: null, pedido: null };
  const entrante = { ...L(c.mensaje), ...(c.aviso && { anuncio: { headline: null, body: c.aviso } }) };
  const generar = createTextGenerator({ inmobiliaria: "Ejemplo Propiedades", ciudad: "Villa Real", backend: catalogoDePrueba(registro), ...opciones });
  const salida = await generar({ live: true, conversationId: "33333333-3333-4333-8333-333333333333",
    turn: { turnId: "a".repeat(64), messages: [{ id: "m1", content: c.mensaje }] },
    context: { conversation: { bot_activo: true }, ficha: {}, reacciones_propiedades: [], busquedas: [], propiedades_compartidas: [],
      alquileres: c.alquileres ?? { contactos: [], pedidos: [] },
      catalogo_propiedades: { ubicaciones: [{ ciudad: "Villa Real", zona: "Barrio Norte" }, { ciudad: "Villa Real", zona: "Barrio Sur" }] },
      mensajes: [...(c.historial ?? []), entrante] } });
  const texto = (Array.isArray(salida) ? salida : salida.replies).join("\n");
  const fallas = [
    "pase" in c && registro.pase !== c.pase && `pase: esperaba ${c.pase ?? "ninguno"} y fue ${registro.pase ?? "ninguno"}`,
    c.pedido && !c.pedido.includes(registro.pedido) && `pedido: esperaba ${c.pedido.join(" o ")} y fue ${registro.pedido ?? "ninguno"}`,
    c.debe && !c.debe.test(texto) && `no aparece ${c.debe}`,
    c.prohibido?.test(texto) && `no debía decir ${c.prohibido}`
  ].filter(Boolean);
  return { caso: c.caso, texto, fallas };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.OPENAI_API_KEY) { console.error("Falta OPENAI_API_KEY en el archivo .env de agent-ia."); process.exit(1); }
  const elegidos = process.argv.slice(2);
  let mal = 0;
  for (const c of CASOS.filter((x) => !elegidos.length || elegidos.includes(x.caso))) {
    const r = await evaluarCaso(c).catch((error) => ({ caso: c.caso, texto: "", fallas: [error.message] }));
    if (r.fallas.length) mal++;
    console.log(`\n${r.fallas.length ? "✗" : "✓"} ${r.caso}\n  Lead: ${c.mensaje}\n  Martina: ${r.texto.replaceAll("\n", "\n    ")}${r.fallas.map((f) => `\n  → ${f}`).join("")}`);
  }
  console.log(mal ? `\n${mal} para revisar.` : "\nTodos los casos bien.");
  process.exitCode = mal ? 1 : 0;
}
