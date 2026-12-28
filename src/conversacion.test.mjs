import assert from "node:assert/strict";
import test from "node:test";
import { criteriosDelCliente, leerTurno, topeConfirmado } from "./conversacion.mjs";

const lead = (contenido, extra) => ({ rol: "lead", contenido, ...extra });
const martina = (contenido) => ({ rol: "agente_ia", contenido });
const turno = (mensajes, actual, contexto = {}, config) =>
  leerTurno({ ...contexto, mensajes: [...mensajes, typeof actual === "string" ? lead(actual) : actual] },
    { messages: [{ id: "m1", content: actual.contenido ?? actual }] }, config);

test("el tope sale de lo que escribió la persona, con su escala y su moneda", () => {
  const previos = [lead("Hasta 80/95mil USD"), martina("Tengo una por USD 130.000"), lead("Con jardín")];
  assert.deepEqual(topeConfirmado(previos), { max: 95000, moneda: "USD" });
  assert.equal(topeConfirmado([...previos, lead("Hasta 1,5 millones de pesos")]).max, 1500000);
  assert.equal(topeConfirmado([...previos, lead("Sin tope")]), null);
  assert.equal(topeConfirmado([lead("Hasta 780")]), null);
  assert.equal(topeConfirmado([lead("Hasta 24 meses")]), null);
  assert.equal(topeConfirmado([lead("Hasta USD 110.000"), lead("Ahora quiero alquilar")]), null);
});

test("lo que corrigió el equipo prevalece sobre el historial y cede ante un mensaje nuevo", () => {
  const mensajes = [lead("Hasta 95 mil USD"), martina("¿Qué zona?")];
  const contexto = { ficha: { presupuesto_max: 88000, moneda: "USD" }, campos_corregidos: ["presupuesto_max"] };
  assert.equal(turno(mensajes, "Centro", contexto).tope.max, 88000);
  assert.equal(turno(mensajes, "Hasta USD 100.000", contexto).tope.max, 100000);
});

test("con dos búsquedas activas no impone un tope a la otra, y la ficha del turno lo actualiza", () => {
  const ficha = { operacion: "comprar", presupuesto_max: 90000, moneda: "USD" };
  assert.equal(turno([], "Hola", { ficha, busquedas: [{ activa: true }, { activa: true }] }).tope, null);
  const t = turno([], "Tengo noventa mil dólares");
  assert.equal(t.tope, null);
  t.conFicha(ficha);
  assert.deepEqual(t.tope, { max: 90000, moneda: "USD" });
});

test("un importe a medias se aclara una sola vez", () => {
  assert.deepEqual(criteriosDelCliente([lead("Tengo 185 para una casa"), martina("¿En qué moneda?"), lead("En dólares")]).importe_pendiente,
    { valor: 185, moneda: "USD" });
  assert.equal(criteriosDelCliente([lead("Tengo 185 para una casa"), lead("Hasta USD 185.000")]).importe_pendiente, undefined);
  assert.equal(criteriosDelCliente([lead("Tengo 15 años de antigüedad")]).importe_pendiente, undefined);
  const mensajes = [lead("Mi presupuesto es de 480"), martina("¿Me confirmás el importe completo y en qué moneda sería?")];
  assert.equal(turno(mensajes, "En pesos").criterios.importe_consultado, true);
  assert.equal(turno(mensajes, "Hasta 490").criterios.importe_consultado, false);
  assert.equal(turno(mensajes, "480 mil pesos").criterios.importe_pendiente, undefined);
});

test("la zona escrita rige hasta que la persona la amplía o nombra otra localidad del catálogo", () => {
  const catalogo_propiedades = { ubicaciones: [{ ciudad: "Villa Real", zona: "Barrio Este" }, { ciudad: "Las Lomas", zona: null }] };
  const previos = [lead("Busco en barrio Este"), martina("Tengo algo en Barrio Oeste")];
  const config = { ciudad: "Villa Real" };
  assert.equal(turno(previos, "¿Hay más?", { catalogo_propiedades }, config).criterios.zona, "este");
  assert.equal(turno(previos, "También puede ser en Las Lomas", { catalogo_propiedades }, config).criterios.zona, undefined);
  assert.equal(turno(previos, "Me da igual la zona", { catalogo_propiedades }, config).criterios.zona, undefined);
  assert.equal(criteriosDelCliente([lead("Barrio Norte o Sur")]).zona, undefined);
});

test("no tener mascotas no es un requisito, y pedir que acepten una sí", () => {
  const sin = [lead("Somos dos y no tenemos mascotas")];
  assert.equal(criteriosDelCliente(sin).sin_mascotas, true);
  assert.equal(criteriosDelCliente([...sin, lead("Ahora necesito que acepten a mi perro")]).sin_mascotas, undefined);
});

test("separa el turno del historial y recuerda lo preguntado y lo enviado", () => {
  const t = turno([lead("Hola"), martina("¿Qué tipo de propiedad buscás?\nhttps://demo.test/s/a/propiedades/casa-1")], "Una casa",
    { propiedades_compartidas: [{ slug: "casa-2", descartada: true }] });
  assert.equal(t.historial.length, 2);
  assert.deepEqual(t.control.ya_preguntado, ["tipo"]);
  assert.deepEqual(t.enviados.sort(), ["casa-1", "casa-2"]);
  assert.deepEqual(t.descartados, ["casa-2"]);
  assert.equal(turno([martina("¿Te paso el enlace de nuevo?")], "Sí, por favor").reenvio_solicitado, true);
  assert.equal(turno([], "No me mandes el link").reenvio_solicitado, false);
});

test("reconoce los cierres sin confundirlos con un descarte", () => {
  for (const texto of ["Perdón, mandé mal", "No, gracias", "Ya conseguí, gracias"]) assert.equal(turno([], texto).control.cierre, true, texto);
  for (const texto of ["Esa no me interesa, ¿tenés otra?", "Gracias, ¿y la cochera?"]) assert.equal(turno([], texto).control.cierre, false, texto);
});

test("quien llega por un aviso empieza por esa propiedad", () => {
  const aviso = (body) => lead("¡Hola! Quiero más información", { anuncio: { headline: null, body } });
  const una = turno([], aviso("Dúplex a estrenar en alquiler. 📍 Los Ceibos 1324. Tres dormitorios"));
  assert.deepEqual([una.anuncio.clase, una.anuncio.referencias, una.anuncio.operacion_pedida], ["domicilio", ["Los Ceibos 1324"], "alquiler"]);
  assert.match(una.pauta, /identificar_propiedad/);
  assert.equal(turno([], aviso("Departamento en venta en Barrio Norte por USD 65.000")).anuncio.clase, "sin_domicilio");
  assert.equal(turno([], aviso("Casas en alquiler ubicada en Los Ceibos 1324 y ubicada en El Tala 865")).anuncio.clase, "varios_domicilios");
  assert.match(turno([], lead("Me interesa comprar", { anuncio: { body: "Casa en alquiler 📍 El Tala 865" } })).pauta, /operación/);
});

test("una visita, una venta propia y una gestión en curso tienen su pauta; un reclamo de inquilino no se deriva de una", () => {
  assert.match(turno([], "¿Cuándo se puede ver?").pauta, /visita/);
  assert.match(turno([], "Quiero vender mi casa").pauta, /tasacion/);
  const texto = "Hablé con ustedes por teléfono para coordinar la visita de Los Ceibos 1324";
  assert.match(turno([], texto).pauta, /derivar_a_vendedor/);
  const inquilino = { alquileres: { contactos: [{ rol: "inquilino" }], pedidos: [] } };
  assert.equal(turno([], "Hablé con ustedes para coordinar el arreglo del termotanque", inquilino).pauta, undefined);
});
