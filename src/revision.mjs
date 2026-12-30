// Última revisión antes de enviar. El modelo propone el texto; acá se corrige lo
// que no puede salir: promesas sin pase, preguntas y enlaces repetidos, ofertas
// fuera del tope o de otra zona y avisos sin verificar.
import { CAMBIO_DE_BUSQUEDA, limpio, temasDePregunta } from "./conversacion.mjs";

const LIMITE = 700;

/** Un mensaje por respuesta; dos solo si es larga. Cada mensaje de más en WhatsApp se paga. */
export function agruparMensajes(texto) {
  const partes = String(texto ?? "").split("|||").map((p) => p.trim()).filter(Boolean);
  const todo = partes.join("\n\n");
  if (partes.length < 2 || todo.length <= LIMITE) return todo ? [todo] : [];
  return [partes[0], partes.slice(1).join("\n\n")];
}

const LLAMADA_INTERNA = /\b(?:recipient_name|tool_calls?|function_call|buscar_propiedades|buscar_similares|identificar_propiedad|ver_propiedad|derivar_a_vendedor|registrar_\w+)\b|["'](?:parameters|arguments|toolInput)["']\s*:|<\|(?:channel|recipient|tool_call)\|>/i;
const PROMESA = /\b(?:te (?:van a |va a |vamos a |estaran? |estamos )?(?:escriben|escribe|escribimos|escribira[n]?|escribir|llama[n]?|llamar|contactan?|contactar|contactaremos|contactara[n]?|deriv[eoa]|paso con)|(?:se )?va[n]? a (?:comunicarse|comunicar con vos|escribirte|contactarte|llamarte)|ya (?:le |les )?(?:pase|envie|avise|derive)|(?:visita|reserva) (?:confirmada|agendada|coordinada)|(?:te |ya )(?:agende|reserve|coordine) (?:la |una )?(?:visita|reserva)|(?:agende|reserve|coordine) (?:la |una )(?:visita|reserva))\b/;
const COMPROMISO = /\b(?:te (?:voy a |vamos a |estoy )?(?:comunic\w* con|conect\w* con|pongo en contacto|pongo en comunicacion|pasa(?:r|mos) con)|(?:asesor|vendedor|equipo|colega)\w* (?:se |te |lo |ya |va a |va a estar ){1,4}(?:contact|escrib|llam|comunic|confirm|revis)\w*)\b/;
const NOVEDAD = /\b(?:(?:te|les?) (?:voy a |vamos a |lo |las? )?(?:avis(?:o|amos|are|aremos)|notific(?:o|amos|are|aremos)|mando novedades|mantengo al tanto)|(?:apenas|cuando|en cuanto) .{0,100}(?:escribo|escribimos|contacto|mando|paso|envio))\b/;
const ANOTADO = /\b(?:(?:dejo|deje|queda|quedo|quedan|quedaron|estan?|fue|fueron) (?:todo |ambos |los dos )?(?:anotad|registrad|cargad|asentad)|(?:anote|registre|cargue|anotamos|registramos|apunte)\b|tome nota|le (?:aviso|avise|paso|pase) al equipo|(?:reclamo|pedido|arreglo) (?:registrado|anotado|cargado))/;

export function confirmaAlta(texto) {
  return ANOTADO.test(limpio(texto).replace(/\s+/g, " "));
}
const OFRECER_PASE = "¿Querés que te pase con el equipo para seguir con tu consulta?";
const ENLACE = /(?:https?:\/\/[^\s]*?)?\/propiedades\/([\w-]+)\/?(?:[?#][^\s]*)?/gi;
const importe = (p) => `${p.moneda === "ARS" ? "$ " : "USD "}${Number(p.precio).toLocaleString("es-AR")}`;

/** Respuestas fijas para quien llega por un aviso: ahí es donde más se inventa. */
function respuestaDelAviso(texto, turno, pasos) {
  const aviso = turno.anuncio;
  const demostrativo = { departamento: "ese depto", monoambiente: "ese monoambiente", casa: "esa casa",
    duplex: "ese dúplex", semipiso: "ese semipiso", local: "ese local", galpon: "ese galpón" }[aviso?.tipos?.[0]];
  if (aviso?.clase === "sin_domicilio" && demostrativo)
    return `Hola, me falta confirmar si ${demostrativo} del aviso sigue disponible. ¿También te servirían opciones parecidas?`;
  if (aviso?.clase === "varios_domicilios" && aviso.referencias.length === 2 && aviso.tipos.length === 1 && aviso.tipos[0] === "casa")
    return `Hola, ¿te interesa la casa de ${aviso.referencias[0]}, la de ${aviso.referencias[1]} o las dos?`;
  if (aviso?.clase !== "domicilio") return texto;

  const igual = (v) => limpio(v).replace(/[^a-z0-9]+/g, " ").trim();
  const [referencia] = aviso.referencias;
  const consultas = pasos.filter((p) => p.herramienta === "identificar_propiedad");
  const paso = consultas.find((p) => igual(p.entrada?.referencia) === igual(referencia));
  if (!paso) return consultas.length ? "Me falta confirmar la propiedad del aviso. ¿Te sirven opciones similares?" : texto;
  const { resultado, propiedad, candidatos = [] } = paso.salida ?? {};
  const pedida = aviso.operacion_pedida;
  const compatible = (p) => !pedida || p.operacion === pedida || p.operacion === "ambos";
  if (resultado === "ambigua" && aviso.tipos.includes("monoambiente")) {
    const unidades = candidatos.filter((p) => ["departamento", "monoambiente"].includes(p.tipo) && p.disponible !== false &&
      igual(p.direccion) === igual(referencia) && (p.tipo === "monoambiente" || p.dormitorios === 0 || /monoambiente/i.test(p.titulo)));
    const validas = unidades.filter(compatible);
    if (!validas.length) return `Me falta confirmar si el monoambiente del aviso sigue disponible${pedida ? ` para ${pedida === "venta" ? "comprar" : "alquilar"}` : ""}. ¿Te sirven opciones similares?`;
    const unica = validas.length === 1 ? validas[0] : null;
    const precio = unica && unica.operacion === pedida && Number(unica.precio) > 0 && ["ARS", "USD"].includes(unica.moneda) ? ` por ${importe(unica)}` : "";
    return `Hola, en ${referencia} tengo ${unica ? "un monoambiente" : "varios monoambientes"}${precio}.` +
      (unica?.link_publico ? `\n\n${unica.link_publico}` : " ¿Querés que te pase los detalles?");
  }
  if (resultado === "identificada" && propiedad?.disponible === false) {
    const estado = { alquilada: "ya se alquiló", vendida: "ya se vendió", reservado: "está reservada" }[propiedad.estado] ?? "no está disponible por ahora";
    return `Hola, esa propiedad ${estado}. ¿Te puedo ofrecer opciones parecidas?`;
  }
  if (propiedad?.operacion && !compatible(propiedad))
    return `En esa dirección tengo una opción en ${propiedad.operacion}. ¿Estás buscando ${pedida === "venta" ? "comprar" : "alquilar"}?`;
  return texto;
}

/** Saca enlaces y preguntas repetidas, y cualquier oferta por encima del tope. */
function corregirOferta(borrador, turno, propiedades) {
  let texto = borrador;
  const enviados = new Set(turno.reenvio_solicitado ? [] : turno.enviados);
  // Lo que ya se sabe tampoco se pregunta, salvo que esté empezando otra búsqueda.
  const preguntados = new Set([...turno.control.ya_preguntado, ...(CAMBIO_DE_BUSQUEDA.test(limpio(turno.mensaje_actual)) ? [] : [
    turno.tope && "presupuesto",
    (["comprar", "alquilar"].includes(turno.ficha.operacion) || turno.anuncio?.operacion_pedida) && "operacion"
  ].filter(Boolean))]);
  const consulta = limpio(turno.mensaje_actual);
  const { tope } = turno;
  const pidePrecio = /(?:precio|cuanto (?:sale|cuesta|vale)|valor|cotiza)/.test(consulta) && !/otras? opcion|alternativas|similares|mas opciones/.test(consulta);
  const recomienda = /(?:te (?:puedo ofrecer|ofrezco|recomiendo)|tengo (?:una?|dos|otras?)\b|estas? opciones|alternativas)/i.test(texto);
  if (tope && (recomienda || !pidePrecio)) {
    const excedido = [...texto.matchAll(/(usd|u\$s|us\$|ars|\$)\s*(\d[\d.,]*\d)(?:\s*(millon(?:es)?|mil|k)\b)?/gi)].some(([, unidad, monto, escala]) => {
      const valor = Number(monto.replace(/[.,](?=\d{3}\b)/g, "").replace(",", "."));
      return (/^(?:ars|\$)$/i.test(unidad) ? "ARS" : "USD") === tope.moneda && valor * (/millon/i.test(escala) ? 1000000 : escala ? 1000 : 1) > tope.max;
    });
    const nombradas = new Set([...texto.matchAll(ENLACE)].map((m) => m[1].toLowerCase()));
    const ofrecidas = propiedades.filter((p) => nombradas.has(p.slug));
    const dentro = ofrecidas.filter((p) => p.moneda === tope.moneda && p.precio > 0 && p.precio <= tope.max);
    if (excedido || dentro.length < ofrecidas.length) {
      // Se arma de nuevo con una fila verificada: no se conserva ni un precio del borrador mezclado.
      const valida = dentro.find((p) => ["disponible", "privado"].includes(p.estado) && p.link_publico && !enviados.has(p.slug));
      texto = valida ? `Dentro de tu presupuesto te puedo ofrecer esta opción.\n${valida.link_publico}`
        : "Esas opciones superan el tope o me falta confirmar el precio. Mantengo el presupuesto que me pasaste.";
    }
  }
  const sinRepetidos = texto.replace(ENLACE, (url, slug) => {
    if (enviados.has(slug.toLowerCase())) return "";
    enviados.add(slug.toLowerCase());
    return url;
  });
  let quitoPregunta = false;
  const partes = sinRepetidos.split(/(\n+|\|\|\||(?=¿)|(?<=\?)\s+)/);
  const quedan = partes.filter((parte) => {
    const temas = temasDePregunta(parte);
    if (temas.some((t) => preguntados.has(t))) { quitoPregunta = true; return false; }
    temas.forEach((t) => preguntados.add(t));
    return true;
  }).join("");
  if (!quitoPregunta && texto === sinRepetidos) return texto;
  // Frases completas: nada de introducciones colgadas de un enlace o una pregunta que ya no está.
  const utiles = quedan.split(/\n|\|\|\|/).map((l) => l.trim()).filter((l) => l &&
    !/^(?:(?:hola|dale|bien|perfecto|ok|si|sí|claro|gracias)[,!. ]*)+(?:\p{Extended_Pictographic})?$|^así te |^si ese tope |^(?:dale,? )?(?:te (?:dejo|paso|mando)|acá tenés|link|enlace|ficha|si querés, te recuerdo).{0,55}:$|^(?:link|enlace|ficha)[ :.!]*$/iu.test(l));
  if (quitoPregunta && /[:,]$/.test(utiles.at(-1) ?? "")) utiles.pop();
  const respuesta = utiles.join("\n").replace(/:\s*$/, ".");
  if (respuesta) return respuesta;
  if (!quitoPregunta) return "Es la misma propiedad que te pasé antes.";
  if (/\b(?:gracias|agradezco)\b/.test(consulta)) return "De nada.";
  const motivo = { operacion: "Para pasarte valores necesito distinguir si es compra o alquiler.",
    tipo: "Podemos dejar abierto el tipo de propiedad y priorizar lo demás.",
    presupuesto: "Podemos seguir sin fijar un presupuesto por ahora.", zona: "Podemos dejar la zona abierta por ahora." };
  const ultimo = turno.historial.findLast((m) => m.rol === "agente_ia")?.contenido;
  const salida = partes.flatMap(temasDePregunta).map((t) => motivo[t]).find(Boolean);
  return salida && salida !== ultimo ? salida : "Dale, lo tengo en cuenta.";
}

/**
 * @param pasos Consultas del turno: { herramienta, entrada, salida, propiedades }.
 * @param pedidoAnotado El backend confirmó un pedido de alquiler, en el turno actual.
 */
export function revisarRespuesta({ texto, turno, pasos = [], pedidos = [], pedidoAnotado = pedidos.some(p => p.guardado), conAlquiler = false }) {
  let borrador = LLAMADA_INTERNA.test(texto) ? "No pude confirmar esos datos. ¿Querés que lo revise una persona del equipo?" : String(texto);
  if (turno.control.cierre && !pedidoAnotado) return ["Dale, gracias por avisar."];
  borrador = respuestaDelAviso(borrador, turno, pasos);
  const plano = limpio(borrador).replace(/\|\|\||\s+/g, " ").replace(/\s+/g, " ");

  // Un pedido anterior solo acredita su estado. Para las altas, la respuesta
  // se construye con los resultados de la herramienta, aun si falló una parte.
  const guardados = pedidos.filter(p => p.guardado);
  if (guardados.length) {
    const titulos = guardados.map(p => p.titulo.replace(/\s+/g, " ").trim()).join(", ");
    const pendiente = guardados.length < pedidos.length ? " Falta confirmar otro pedido. ¿Me precisás el problema y la dirección?" : "";
    const urgente = /(?:olor a gas|incendio|fuego|riesgo electrico|peligro inmediato)/.test(limpio(turno.mensaje_actual))
      ? "Ponete a salvo y llamá a emergencias. " : "";
    return [urgente + "Anoté para el equipo: " + titulos + "." + pendiente];
  }
  if (!pedidoAnotado && confirmaAlta(plano)) return ["No pude dejar anotado tu pedido. ¿Me lo contás de nuevo con la dirección de la propiedad?"];
  // El aviso de novedades existe, pero la persona lo activa escribiendo AVISARME.
  if (!pedidoAnotado && !/\bavisarme\b/.test(plano) && NOVEDAD.test(plano)) return ["¿Querés que te pase con una persona del equipo para que siga tu búsqueda?"];

  const { criterios } = turno;
  const propiedades = pasos.flatMap((p) => p.propiedades ?? []);
  const lista = /\/propiedades\/|te (?:puedo ofrecer|ofrezco)|tengo (?:un|dos|estas|estos)|dentro de ese tope/.test(plano);
  if (criterios.importe_pendiente && !conAlquiler) {
    const preguntaImporte = /\?/.test(plano) && /importe|moneda|monto|presupuesto|tope|escala|\busd\b|\bars\b|\$|pesos|dolares|\bmil(?:es)?\b/.test(plano);
    const supone = /dentro de (?:ese|tu) (?:rango|tope|presupuesto)|(?:hasta|tope|presupuesto|con)\s+(?:de\s+)?(?:usd|ars|\$)?\s*\d/.test(plano);
    if (criterios.importe_consultado && (preguntaImporte || supone || /(?:confirm|pas|dec)\w* (?:el |tu )?(?:importe|monto|presupuesto)/.test(plano)))
      return [/gracias/i.test(turno.mensaje_actual) ? "De nada, quedo a mano." : "Dale, lo tengo en cuenta."];
    if (!criterios.importe_consultado && (preguntaImporte || lista || supone || /no tengo|no hay/.test(plano)))
      return [criterios.importe_pendiente.moneda ? "¿Me confirmás el importe completo?" : "¿Me confirmás el importe completo y en qué moneda sería?"];
  }
  const otraZona = (v) => [...limpio(v).matchAll(/\b(?:barrio|zona)\s+(norte|sur|este|oeste)\b/g)].some((m) => m[1] !== criterios.zona);
  const fueraDeZona = criterios.zona && lista && (otraZona(plano) ||
    propiedades.some((p) => borrador.includes(`/propiedades/${p.slug}`) && otraZona(p.zona)));
  if (fueraDeZona || (criterios.sin_mascotas && /\b(?:que|donde) no (?:admita|acepte|permita)n? mascotas/.test(plano)))
    return ["No pude confirmar una opción con esas condiciones. ¿Querés que lo revise una persona del equipo?"];

  // Solo el pase confirmado, que tiene su propio texto, puede decir que alguien va a escribir.
  const promete = (v) => { const l = limpio(v); return PROMESA.test(l) || COMPROMISO.test(l); };
  if (!pedidoAnotado && promete(plano)) {
    const resto = borrador.split(/\n+|\|\|\|/).map((l) => l.trim()).filter((l) => l && !promete(l) && !/visita|coordinar|reserv|agend/i.test(l)).join("\n");
    borrador = pasos.length && resto.length > 25 && !promete(resto) ? resto : OFRECER_PASE;
  }
  return agruparMensajes(corregirOferta(borrador, turno, propiedades));
}
