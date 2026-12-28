import assert from "node:assert/strict";
import test from "node:test";
import { leerTurno } from "./conversacion.mjs";
import { agruparMensajes, revisarRespuesta } from "./revision.mjs";

const lead = (contenido, extra) => ({ rol: "lead", contenido, ...extra });
const martina = (contenido) => ({ rol: "agente_ia", contenido });
const url = (slug) => `https://demo.test/s/a/propiedades/${slug}`;
function salida(texto, mensajes, actual, { contexto, pasos, ...opciones } = {}) {
  const entrada = typeof actual === "string" ? lead(actual) : actual;
  const turno = leerTurno({ ...contexto, mensajes: [...mensajes, entrada] }, { messages: [{ id: "m1", content: entrada.contenido }] });
  return revisarRespuesta({ texto, turno, pasos, ...opciones }).join("\n");
}
const busqueda = (...propiedades) => [{ herramienta: "buscar_propiedades", entrada: {}, salida: {}, propiedades:
  propiedades.map(([slug, precio, moneda, zona]) => ({ slug, precio, moneda, zona, estado: "disponible", link_publico: url(slug) })) }];

test("un enlace por propiedad: conserva el dato nuevo y saca el que ya se mandó", () => {
  assert.equal(salida(`Sale USD 86.000.\nTe paso el link:\n${url("uno")}?x=1\nOtra opción\n${url("dos")}\n${url("dos")}`, [martina(url("uno"))], "¿Cuánto vale?"),
    `Sale USD 86.000.\nOtra opción\n${url("dos")}`);
  assert.equal(salida(`Sí, tiene cochera.\n${url("uno")}`, [], "¿Tiene cochera?", { contexto: { propiedades_compartidas: [{ slug: "uno" }] } }), "Sí, tiene cochera.");
  assert.equal(salida(url("uno"), [martina(url("uno"))], "Reenviame el link"), url("uno"));
});

test("no repite una pregunta con otras palabras y permite cambiar de búsqueda", () => {
  for (const [antes, ahora] of [["¿Querés comprar o alquilar?", "¿Lo buscás para alquiler o compra?"],
    ["¿Qué tipo de propiedad buscás?", "¿Buscás casa o depto?"], ["Decime en qué zona buscás.", "¿Algún barrio preferís?"],
    ["¿Hasta cuánto podés pagar?", "¿Qué presupuesto manejás?"]]) {
    assert.equal(salida(`Tiene patio. ${ahora}`, [martina(antes)], "¿Tiene patio?"), "Tiene patio.");
    assert.equal(salida(ahora, [martina(antes)], "Cambié de búsqueda"), ahora);
  }
});

test("no pregunta lo que la persona ya dijo", () => {
  assert.equal(salida("Hoy no tengo otra. ¿Hasta cuánto podés gastar?", [lead("Hasta 90 mil dólares")], "¿Alguna más?"), "Hoy no tengo otra.");
  const contexto = { ficha: { operacion: "comprar" } };
  assert.equal(salida("Tiene patio. ¿Querés comprar o alquilar?", [], "¿Tiene patio?", { contexto }), "Tiene patio.");
  assert.match(salida("¿Querés comprar o alquilar?", [], "Cambié de búsqueda", { contexto }), /comprar o alquilar/);
  assert.equal(salida("¿Ese tope incluye expensas?", [lead("Hasta 90 mil dólares")], "Dale"), "¿Ese tope incluye expensas?");
});

test("un cierre no dispara preguntas ni ofertas", () => {
  assert.equal(salida(`Tengo otra casa. ${url("dos")} ¿Querés verla?`, [], "No, gracias"), "Dale, gracias por avisar.");
});

test("sin pase confirmado no promete un contacto, y un pedido de alquiler anotado sí puede avisarlo", () => {
  for (const texto of ["Te comunico con un asesor.", "Un vendedor te va a llamar.", "El equipo te escribe por acá.", "Ya agendé la visita."])
    assert.match(salida(texto, [], "Me interesa"), /\?$/, texto);
  assert.equal(salida("Listo, ya le avisé al equipo por la pérdida de agua.", [], "Se rompió un caño", { pedidoAnotado: true, conAlquiler: true }),
    "Listo, ya le avisé al equipo por la pérdida de agua.");
  assert.match(salida("Listo, quedó anotado tu reclamo.", [], "Se rompió un caño", { conAlquiler: true }), /No pude dejar anotado/);
});

test("no promete novedades por su cuenta, pero explica cómo activarlas", () => {
  assert.doesNotMatch(salida("Cuando aparezca otra casa te aviso.", [], "Dale"), /te aviso/);
  assert.match(salida("Si querés que te avise, escribí AVISARME en un mensaje aparte.", [], "Avisame si entra algo"), /AVISARME/);
});

test("no recomienda por encima del tope y puede informar un precio puntual", () => {
  const previos = [lead("Hasta 90 mil dólares")];
  assert.doesNotMatch(salida("Te puedo ofrecer una casa por USD 95.000", previos, "Otra casa"), /95.000/);
  assert.equal(salida("Sale USD 95.000.", previos, "¿Cuánto sale esa casa?"), "Sale USD 95.000.");
  assert.doesNotMatch(salida(url("casa"), previos, "Otra opción", { pasos: busqueda(["casa", 95000, "USD"]) }), /http/);
  const mezcla = salida(["uno", "dos", "tres"].map(url).join("\n"), [lead("Hasta USD 100.000")], "Otras opciones",
    { pasos: busqueda(["uno", 110000, "USD"], ["dos", 99000, "USD"], ["tres", 70000, "ARS"]) });
  assert.match(mezcla, /dos/);
  assert.doesNotMatch(mezcla, /uno|tres/);
});

test("con un importe a medias pregunta antes de ofrecer y no insiste", () => {
  assert.match(salida("Tengo dos casas por USD 185.000", [lead("Tengo 185 para una casa")], "Busco casa"), /importe completo/);
  const previos = [lead("Mi presupuesto es de 480"), martina("¿Me confirmás el importe completo y en qué moneda sería?")];
  assert.doesNotMatch(salida("¿Cuánto sería en pesos?", previos, "En pesos"), /\?/);
});

test("no ofrece en otra zona que la escrita", () => {
  assert.doesNotMatch(salida("Te ofrezco un depto en Barrio Oeste", [], "Busco en barrio Este"), /Oeste/);
  assert.doesNotMatch(salida(`Te puedo ofrecer este depto ${url("x")}`, [], "Busco en barrio Este", { pasos: busqueda(["x", 1, "USD", "Barrio Oeste"]) }), /http/);
});

test("a quien llega por un aviso le contesta con lo verificado", () => {
  const aviso = lead("Me interesa alquilar", { anuncio: { body: "Casa en alquiler 📍 El Tala 865" } });
  const paso = (salidaPaso) => [{ herramienta: "identificar_propiedad", entrada: { referencia: "El Tala 865" }, salida: salidaPaso }];
  assert.match(salida("Sigue disponible", [], aviso, { pasos: paso({ resultado: "identificada", propiedad: { estado: "alquilada", disponible: false } }) }), /ya se alquiló/);
  assert.match(salida("Sigue disponible", [], aviso, { pasos: paso({ resultado: "identificada", propiedad: { operacion: "venta" } }) }), /opción en venta/);
  const suelto = lead("Hola", { anuncio: { body: "Departamento en venta en Barrio Norte por USD 65.000" } });
  assert.match(salida("Tengo este otro", [], suelto), /ese depto del aviso sigue disponible/);
});

test("una llamada interna escrita como texto nunca sale", () => {
  assert.match(salida('buscar_propiedades {"parameters": {}} Tengo una casa', [], "Busco casa"), /^No pude confirmar/);
});

test("manda un solo mensaje, o dos si es largo", () => {
  assert.deepEqual(agruparMensajes("Hola|||Tengo una casa"), ["Hola\n\nTengo una casa"]);
  assert.equal(agruparMensajes(`${"a".repeat(600)}|||${"b".repeat(200)}|||c`).length, 2);
});
