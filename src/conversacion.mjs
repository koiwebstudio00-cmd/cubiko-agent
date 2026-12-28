// Lectura del chat en código. Lo que ya se preguntó, lo que ya se mandó y los
// límites que puso la persona se calculan acá, no quedan a criterio del modelo.
// Mismas reglas que la Martina de Lamelas, sin barrios ni datos de una inmobiliaria.

export const limpio = (valor) => String(valor ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const numero = (texto) => Number(texto.replace(/[.,](?=\d{3}\b)/g, "").replace(",", "."));
export const CAMBIO_DE_BUSQUEDA = /\b(?:cambie de busqueda|otra busqueda|ahora (?:busco|quiero) (?:comprar|alquilar)|empecemos de nuevo)\b/;

/** Tope vigente. Solo lo cambia la persona. `corregido`: lo editó el equipo y manda sobre el historial. */
export function topeConfirmado(mensajes, ficha = {}, corregido = false) {
  let tope = ficha?.presupuesto_max > 0 && ["ARS", "USD"].includes(ficha.moneda)
    ? { max: Number(ficha.presupuesto_max), moneda: ficha.moneda } : null;
  let anterior = "";
  for (const [i, m] of mensajes.entries()) {
    const texto = limpio(m.contenido);
    if (m.rol !== "lead") { anterior = texto; continue; }
    if (corregido && i !== mensajes.length - 1) continue;
    if (CAMBIO_DE_BUSQUEDA.test(texto) || /\b(?:sin (?:limite|tope|presupuesto)|no tengo (?:limite|tope|presupuesto))\b/.test(texto)) tope = null;
    const responde = /(?:presupuesto|tope|cuanto.*(?:gastar|pagar))/.test(anterior);
    anterior = "";
    // El extremo de un rango hereda la escala y la moneda escritas. Nunca se adivina un multiplicador.
    const hallado = /(?:\b(?:hasta|tope|presupuesto|no mas de|no (?:se )?pase de|maximo|puedo (?:pagar|gastar)|dispongo de|entre)\s*(?:(?:es|seria|de|del|unos?|aprox\.?)\s+)*|^)(usd|u\$s|us\$|ars|\$)?\s*(\d(?:[\d.,]*\d)?)(?:\s*(?:\/|-|a|y|o)\s*(?:usd|u\$s|us\$|ars|\$)?\s*(\d[\d.,]*\d))?\s*(millon(?:es)?|mil|k)?\s*(?:de )?(usd|u\$s|us\$|ars|pesos|dolares)?\b/.exec(texto);
    if (!hallado) continue;
    const [todo, antes, primero, ultimo, escala, despues] = hallado;
    if (!responde && !/^(?:hasta|tope|presupuesto|no |maximo|puedo|dispongo|entre)/.test(todo)) continue;
    const resto = texto.slice(texto.indexOf(todo) + todo.length).trim();
    if (/^(?:anos|meses|dias|metros|m2|personas|cuotas|dormitorios|ambientes|de expensas)\b/.test(resto)) continue;
    const unidad = despues || antes;
    const moneda = /usd|u\$s|us\$|dolares/.test(unidad) ? "USD" : /ars|pesos|\$/.test(unidad) ? "ARS" : null;
    const max = numero(ultimo || primero) * (escala?.startsWith("millon") ? 1000000 : escala ? 1000 : 1);
    tope = moneda && Number.isFinite(max) && max >= 1000 ? { max, moneda } : null;
  }
  return tope;
}

/** Tema de una pregunta, sin importar cómo esté escrita. Las que hablan de una unidad concreta no cuentan. */
export function temasDePregunta(texto) {
  const linea = limpio(texto);
  if (!/\?|\b(?:decime|contame|pasame|indicame|confirmame|me decis|me pasas)\b/.test(linea)) return [];
  if (/\b(?:visita|coordinar|reserva|asesor|vendedor|equipo|horario|incluye|expensas incluidas|ampliar|confirmar disponibilidad)\b/.test(linea)) return [];
  const temas = [];
  if (/\b(?:alquil\w*|rent\w*)\b.*\b(?:compr\w*|venta)\b|\b(?:compr\w*|venta)\b.*\balquil\w*|que operacion/.test(linea)) temas.push("operacion");
  if (/que tipo (?:de (?:propiedad|inmueble|vivienda)|buscas)|\b(?:casa|depto|departamento|duplex|local)\s*(?:,|o|u)\s*(?:una? |un )?(?:casa|depto|departamento|duplex|local|terreno|galpon|monoambiente)\b/.test(linea)) temas.push("tipo");
  if (/(?:que|cual|alguna|por cual) (?:otra )?(?:zona|barrio|localidad)|(?:zona|barrio) (?:preferis|te sirve|buscas|en mente)|donde buscas/.test(linea)) temas.push("zona");
  if (/presupuesto|(?:cuanto|tope|monto).*(?:gastar|pagar|manejas|tenes|mes)|hasta cuanto/.test(linea)) temas.push("presupuesto");
  if (/cuantos? (?:dormitorios|habitaciones|ambientes)/.test(linea)) temas.push("dormitorios");
  if (/\b(?:vivir|vivienda)\b.*\bcomercial\b|que uso/.test(linea)) temas.push("uso");
  return temas;
}

/** Fichas ya enviadas en el chat y si la persona pidió que se las manden otra vez. */
export function enlacesEnviados(compartidas, historial, actual) {
  const enviados = new Set((compartidas ?? []).map((p) => p?.slug).filter(Boolean).map((s) => s.toLowerCase()));
  const previos = historial.filter((m) => m.rol === "agente_ia" || m.rol === "vendedor");
  for (const m of previos)
    for (const [, slug] of String(m.contenido).matchAll(/\/propiedades\/([a-z0-9-]+)/ig)) enviados.add(slug.toLowerCase());
  const texto = limpio(actual);
  const pedido = !/\bno (?:me )?(?:mand|pas|envi|reenvi)\w*/.test(texto) &&
    (/\b(?:reenvi\w*|(?:pasa|manda|mostra)me(?: por favor)?[.! ]*$|(?:pas|mand|mostr|envi|comparti)\w*.*(?:otra vez|de nuevo|mism[ao]|link|enlace|ficha)|(?:link|enlace|ficha).*(?:otra vez|de nuevo|no abre|no funciona)|volver a ver)\b/.test(texto) ||
      /^(?:si+|dale|por favor|ok)\b/.test(texto) && /(?:paso|mando|reenvio|envio).*(?:link|enlace|ficha).*\?/i.test(limpio(previos.at(-1)?.contenido)));
  return { enviados: [...enviados], pedido };
}

function estadoDelDialogo(historial, actual) {
  const preguntados = new Set();
  for (const m of [...historial, { rol: "lead", contenido: actual }]) {
    if (m.rol === "lead" && CAMBIO_DE_BUSQUEDA.test(limpio(m.contenido))) preguntados.clear();
    if (m.rol !== "agente_ia") continue;
    for (const parte of String(m.contenido).split(/\n|¿|(?<=\?)/)) temasDePregunta(parte).forEach((t) => preguntados.add(t));
  }
  const cierre = /^(?:(?:hola|uy|ay|perdon|disculpa|gracias|no|se|es que|esq|lo|me|fue)[ ,.!]+)*(?:mande mal|equivoque|mando solo|envio solo|por error|sin querer|ya consegui|no gracias|no,? gracias|no me interesa)(?:[ ,.!]*(?:gracias|perdon|disculpa|nada mas|por error|sin querer))*[ ,.!]*$/.test(limpio(actual));
  return { ya_preguntado: [...preguntados], cierre };
}

/** Importe a medias, "no tengo mascotas" y zona escrita por la persona. `otras`: demás localidades del catálogo. */
export function criteriosDelCliente(mensajes, otras = []) {
  const estado = {};
  let anterior = "";
  const otraLocalidad = (texto) => otras.some((l) => l && ` ${texto.replace(/[^a-z0-9]+/g, " ")} `.includes(` ${l} `));
  for (const m of mensajes) {
    const texto = limpio(m.contenido);
    if (m.rol !== "lead") { if (!m.automatico) anterior = texto; continue; }
    const monto = /(?:\b(?:hasta|tope|presupuesto|no mas de|dispongo de|tengo)\s*(?:(?:es|de|del|unos?|aprox\.?)\s+)*|^)(us\$|usd|u\$s|ars|\$)?\s*(\d{2,3}(?:[.,]\d{3})*|\d{4,})\b(.*)/i.exec(texto);
    if (monto && (monto[0].trimStart() !== texto || /^(?:hasta|tope|presupuesto|no mas de|dispongo de|tengo)/.test(monto[0]) ||
        /presupuesto|tope|cuanto|monto/.test(anterior) || monto[1] || /dolares|pesos|usd|ars/.test(monto[3]))) {
      const valor = Number(monto[2].replace(/[.,]/g, ""));
      const resto = monto[3].trim();
      if (!/^(?:anos|meses|dias|personas|metros|m2|m²|ambientes|dormitorios|cuotas|hs|horas|mascotas?|perros?|gatos?|hijos?)\b/.test(resto)) {
        const unidad = `${monto[1] ?? ""} ${resto}`;
        const moneda = /usd|us\$|u\$s|\bus\b|dolares/.test(unidad) ? "USD" : /pesos|ars/.test(unidad) ? "ARS" : null;
        if (/^(?:(?:\/|-|a |y |o )\s*\d+\s*)?(?:mil(?:es)?|millon(?:es)?|k)\b/.test(resto) || valor >= 1000 && (moneda || valor >= 100000)) delete estado.importe_pendiente;
        else if (valor > 0) estado.importe_pendiente = { valor, moneda };
      }
    }
    const pendiente = estado.importe_pendiente;
    if (pendiente) {
      const confirma = /^(?:si+|exacto|correcto|asi es|claro)\b/.test(texto) && !/\bo\b/.test(anterior) &&
        new RegExp(`\\b${pendiente.valor}(?:[.,]000| mil)\\b`).test(anterior);
      if (confirma || /\b(?:\d{6,}|\d{1,3}[.,]\d{3}[.,]\d{3}|\d+ (?:mil|millones))\b/.test(texto) ||
          /^(?:en )?(?:mil|miles|millones)\b/.test(texto) || /sin (?:limite|tope|presupuesto)/.test(texto)) delete estado.importe_pendiente;
      else if (/\b(?:dolares|usd)\b/.test(texto)) pendiente.moneda = "USD";
      else if (/\b(?:pesos|ars)\b/.test(texto)) pendiente.moneda = "ARS";
    }
    if (/\b(?:sin mascotas?|no (?:tenemos|tengo|llevo|llevamos) (?:ninguna? )?(?:mascotas?|perros?|gatos?))\b/.test(texto)) estado.sin_mascotas = true;
    const afirma = texto.replace(/\bno (?:tenemos|tengo|llevo|llevamos)\b/g, "");
    if (/\b(?:que (?:si )?(?:acepte[n]?|admita[n]?|permita[n]?)|(?:con|tengo|tenemos) (?:un[ao]? |dos |mi |mis )?(?:mascotas?|perr\w+|gat\w+)|que no (?:acepte|admita|permita))\b/.test(afirma)) delete estado.sin_mascotas;
    if (/\b(?:cualquier zona|otra zona|otras zonas|amplia\w* la zona|me da igual la zona|sin preferencia de zona)\b/.test(texto) ||
        (/^(?:si+|dale|ok|bueno)\b/.test(texto) && /ampli\w*|otras? zonas?|otros? barrios?/.test(anterior))) delete estado.zona;
    const zonas = [...texto.matchAll(/\b(?:barrio|zona|b[°º])\s*(norte|sur|este|oeste)\b/g)];
    if (zonas.length) {
      const dudosa = /\b(?:no en|menos|excepto|evitar|tambien|o en|idealmente|preferentemente|en lo posible|soy de|vivo en|resido en)\b|\bo (?:sur|norte|este|oeste|centro)\b/.test(texto);
      if (zonas.length === 1 && !dudosa && !otraLocalidad(texto)) estado.zona = zonas[0][1];
      else delete estado.zona;
    } else if (otraLocalidad(texto) || /\b(?:en (?:el )?(?:micro)?centro|otra localidad|en barrio \w+|en zona \w+)\b/.test(texto)) delete estado.zona;
    anterior = "";
  }
  return estado;
}

const TOPE_SUELTO = /^(?:no mas de|hasta|mi presupuesto es(?: de)?|tope(?: de)?)\s*(?:usd|u\$s|ars|\$|us\$)?\s*[\d.,]+(?:\s*(?:mil|millones?))?(?:\s*(?:usd|us|u\$s|ars|pesos|dolares))?[.! ]*$/;
const APERTURA = /^(?:(?:hola|buenas|buen dia|buenas tardes|buenas noches|buenos dias)[!, .]*)*(?:me interesa(?: alquilar| comprar)?|(?:quiero |quisiera |necesito )?(?:mas |obtener mas )?inf(?:o|ormacion)?(?: (?:de|del|sobre)(?: la| el| esta?e?)? \w+)?|quiero alquilar|quiero comprar)?[!. ]*$/;

/** Qué dice el aviso por el que llegó. Es publicidad: orienta, no confirma stock ni preferencias. */
function leerAnuncio(texto, mensaje) {
  const cuerpo = limpio(texto);
  const aviso = { texto, disponibilidad: "sin verificar" };
  const alquiler = /\b(?:alquiler(?:es)?|se alquila)\b/.test(cuerpo);
  const venta = /\b(?:ventas?|se vende)\b/.test(cuerpo);
  if (alquiler !== venta && !/\b(?:captando|captacion|tasacion|buscamos|no se alquila|no se vende)\b/.test(cuerpo))
    aviso.operacion_del_aviso = alquiler ? "alquiler" : "venta";
  const direcciones = [];
  // Exige una marca de dirección. Un importe o los dormitorios no son una altura.
  for (const [, via, altura] of texto.matchAll(/(?:📍[️🏻]?\s*|ubicad[oa]\s+en\s+)(?:ubicad[oa]\s+en\s+)?([\p{L}.'’ -]{2,55}?)\s+([1-9]\d{1,4})(?!\d|[.,]\d)(?!\s*(?:dorm|baño|ambiente|m²|mil))/giu)) {
    if (!/\b(?:usd|ars|pesos|dolares|precio|desde|hasta|expensas|cuotas|metros|adjudicacion)\b/.test(limpio(via))) direcciones.push(`${via.trim()} ${altura}`);
  }
  aviso.referencias = [...new Set(direcciones)];
  aviso.tipos = [...new Set([...cuerpo.matchAll(/\b(monoambientes?|departamentos?|duplex|casas?|semi ?pisos?|galpones|locales?)\b/g)]
    .map(([, t]) => t.replace(/(galpon|local)es$/, "$1").replace(/s$/, "").replace(" ", "")))];
  aviso.operacion_pedida = mensaje.includes("comprar") ? "venta" : mensaje.includes("alquilar") ? "alquiler" : aviso.operacion_del_aviso ?? null;
  return { aviso, alquiler, venta, cuerpo };
}

function pautaDelAnuncio({ aviso, alquiler, venta, cuerpo }, mensaje) {
  if ((mensaje.includes("comprar") && alquiler && !venta) || (mensaje.includes("alquilar") && venta && !alquiler))
    return "El pedido y la operación del aviso difieren. Aclará cuál operación quiere antes de ofrecer.";
  if (aviso.referencias.length > 1) {
    aviso.clase = "varios_domicilios";
    return "Nombrá las opciones del aviso en una sola pregunta para elegir cuál o si quiere todas. No pidas el tipo.";
  }
  if (aviso.referencias.length === 1) {
    aviso.clase = "domicilio";
    return "Llamá ahora a identificar_propiedad con la referencia del aviso. No preguntes el tipo ni vuelvas a pedir la dirección. Si no se identifica con esa altura completa, ejecutá derivar_a_vendedor por fuera_de_alcance. Si hay varias unidades, distinguí solo las del tipo publicado.";
  }
  if (/carrusel|algunas de nuestras|tenemos opciones para vos/.test(cuerpo)) {
    aviso.clase = "seleccion";
    return "El aviso reúne varias opciones. Preguntá cuál le interesó o un dato que permita elegir. Si todas son del mismo tipo, no pidas el tipo.";
  }
  const conReferencia = /\/propiedades\/|https?:|\b(?:codigo|ref\.?|id)\s*[:#]?\s*\w+\d/.test(cuerpo) ||
    /\b[\p{L}]{3,}\s+\d{2,5}\b/iu.test(cuerpo.replace(/(?:usd|ars|u\$s|\$)\s*[\d.,]+|\b\d+\s*(?:hs|cuadras|metros|m2|m²|horas)\b/g, ""));
  if (!conReferencia && aviso.tipos.length === 1 && !/captando|buscamos|tasacion/.test(cuerpo)) aviso.clase = "sin_domicilio";
  return "Atendé el aviso puntual. Si hay precio y zona, buscá coincidencias por el importe exacto, con mínimo y máximo iguales. Es una pista, nunca el presupuesto de la persona. No listes alternativas hasta que las acepte. Sin identidad confirmada, decí que falta confirmar si sigue disponible y preguntá si también le sirven parecidas. No pidas que reenvíe el mismo aviso.";
}

/** Todo lo que el código sabe del turno antes de llamar al modelo. */
export function leerTurno(context, turn, { ciudad } = {}) {
  const mensajes = (context.mensajes ?? []).filter((m) => ["lead", "agente_ia", "vendedor"].includes(m.rol));
  // Los mensajes del turno ya figuran al final del historial.
  const entrantes = (turn?.messages ?? []).map((m) => String(m.content).trim());
  let corte = mensajes.length;
  while (corte > 0 && mensajes[corte - 1].rol === "lead" && (entrantes.length ? entrantes.includes(String(mensajes[corte - 1].contenido).trim()) : corte === mensajes.length)) corte--;
  const actuales = mensajes.slice(corte);
  const historial = mensajes.slice(0, corte);
  const actual = entrantes.length ? entrantes.join("\n") : actuales.map((m) => m.contenido).join("\n");
  const mensaje = limpio(actual).replace(/[¡¿]/g, "");
  const hilo = [...historial, ...(actuales.length ? actuales : [{ rol: "lead", contenido: actual }])];

  const ficha = context.ficha ?? {};
  const corregidos = context.campos_corregidos ?? [];
  const variasBusquedas = (context.busquedas ?? []).filter((b) => b.activa).length > 1;
  const principal = limpio(ciudad);
  const ciudades = [...new Set((context.catalogo_propiedades?.ubicaciones ?? []).map((u) => limpio(u.ciudad)).filter(Boolean))];
  const otras = principal ? ciudades.filter((c) => c !== principal) : ciudades.length > 1 ? ciudades : [];
  const criterios = criteriosDelCliente(hilo, otras);
  const control = estadoDelDialogo(historial, actual);
  const { enviados, pedido } = enlacesEnviados(context.propiedades_compartidas, historial, actual);
  const calcularTope = (vigente) => variasBusquedas ? null
    : topeConfirmado(hilo, vigente, corregidos.some((c) => ["presupuesto_max", "moneda"].includes(c)));

  const cita = actuales.findLast((m) => m.cita)?.cita;
  const conAviso = actuales.find((m) => m.anuncio);
  const textoAviso = [conAviso?.anuncio?.headline, conAviso?.anuncio?.body].filter(Boolean).join("\n").trim();
  const lectura = textoAviso ? leerAnuncio(textoAviso, mensaje) : null;
  const apertura = APERTURA.test(mensaje);
  const lineas = mensaje.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const topeConApertura = lineas.length === 2 && lineas.some((l) => TOPE_SUELTO.test(l)) && lineas.some((l) => /^me interesa(?: alquilar| comprar)?[!. ]*$/.test(l));
  const delLead = historial.filter((m) => m.rol === "lead");
  const conAlquiler = Boolean(context.alquileres?.contactos?.length);

  let pauta;
  if (cita && !cita.desconocida) pauta = "Resolvé lo citado según el pedido actual. No elijas otra propuesta del historial.";
  else if (topeConApertura || TOPE_SUELTO.test(mensaje))
    pauta = "Si conocés la operación y busca alternativas, preguntá solo lo que falte de tipo y zona en una pregunta breve. Si ya lo sabés, aplicá el nuevo tope y ofrecé opciones. Conservá el tope de la persona.";
  else if (lectura && apertura) pauta = pautaDelAnuncio(lectura, mensaje);
  else if (/\bme gustan (?:mucho )?(?:ambas|las dos)\b/.test(mensaje))
    pauta = "Solo expresó interés. Ayudá a comparar, sin coordinar ni prometer contacto.";
  else if (/\b(?:no me interesa|ya consegui|no gracias)\b/.test(mensaje) && /gracias|ya consegui/.test(mensaje) && !/otra|alternativa|\?/.test(mensaje))
    pauta = "Cerrá con un agradecimiento breve, sin preguntas ni nuevas ofertas.";

  let prioridad = false;
  // Con un alquiler en curso, "hablé con ustedes" suele ser un reclamo: no se deriva de una.
  if (!conAlquiler) {
    const cliente = limpio([...delLead.slice(-5).map((m) => m.contenido), actual].join(" "));
    if (/\b(?:hable|hablo|hablamos|se comunico|me comunique|nos comunicamos|llame|me llamaron|me atendio)\b/.test(cliente) &&
        /\b(?:visita\w*|ir a ver|coordinar|confirmar|confirmas|confirman|corroborar)\b/.test(cliente)) {
      pauta = "Si retoma una gestión con el equipo por una unidad, llamá directamente a derivar_a_vendedor, sin identificar_propiedad ni ver_propiedad. Motivo visita o pedido_humano. Copiá la referencia de la persona y su última corrección. No pidas presupuesto ni repitas la búsqueda.";
      prioridad = true;
    } else if (/\b(?:vendo|vender(?:lo|la)?|poner en venta)\b/.test(mensaje)) {
      pauta = "Si encarga vender su inmueble, derivá por tasacion con los datos del inmueble. No demores el pase para completar datos. Distinguí a quien vende por su cuenta para poder comprar.";
      prioridad = true;
    }
  }
  if (!pauta && ficha.operacion && /\b(?:otra|otras|alternativas|mas opciones|algo mas|algo parecido|lo mismo|novedades)\b/.test(mensaje))
    pauta = "Retomá la búsqueda con la ficha. Usá la operación y los filtros vigentes sin volver a preguntarlos. Ofrecé únicamente opciones nuevas y compatibles.";
  if (!prioridad && criterios.importe_pendiente) {
    // La aclaración se pide una sola vez por importe.
    const importe = String(criterios.importe_pendiente.valor);
    const desde = historial.findLastIndex((m) => m.rol === "lead" && String(m.contenido).replace(/[.,]/g, "").split(/\D+/).includes(importe));
    criterios.importe_consultado = desde >= 0 && historial.slice(desde + 1).some((m) => m.rol === "agente_ia" && /\?/.test(m.contenido) &&
      /(?:importe|monto|presupuesto|moneda|escala|tope|\busd\b|\bars\b|\$|pesos|dolares|\bmil(?:es)?\b)/.test(limpio(m.contenido)));
    pauta = criterios.importe_consultado
      ? "Ya preguntaste por el importe. No repitas la pregunta ni la reformules. Respondé solo a lo nuevo. Si agradece, cerrá breve. Podés atender otras consultas sin aplicar un tope."
      : "Falta confirmar la escala o la moneda del importe. Si sigue buscando, preguntá una sola vez por el importe completo antes de aplicar un tope. Nunca multipliques por mil por tu cuenta. Priorizá visitas, pases y cierres explícitos.";
  }
  if (!prioridad && !conAlquiler && !/\b(?:foto|fotos|video|videos|link|enlace|precio|detalles)\b/.test(mensaje) &&
      /\b(?:cuando (?:se (?:lo |la )?puede|puedo|podemos) (?:ir a )?ver|(?:para|quiero|quisiera|puedo|podemos) (?:ir a )?ver(?:lo|la|los|las)|podemos ver|visitar\w*|coordinar (?:una |la )?visita)\b/.test(mensaje))
    pauta = "Atendé primero la visita. Si la unidad está elegida, incluso si pide ver todas las que le acabás de ofrecer, derivá por visita. Si falta identificar el aviso, pedí una pista útil o derivá para verificarlo. No ofrezcas otra propiedad en lugar de atender la visita.";
  if (control.cierre) pauta = "Cerrá con un agradecimiento breve. No uses herramientas de búsqueda ni hagas preguntas.";

  return {
    mensaje_actual: actual, historial, hilo, ficha, control, criterios, pauta, enviados, reenvio_solicitado: pedido,
    descartados: (context.propiedades_compartidas ?? []).filter((p) => p.descartada).map((p) => p.slug),
    anuncio: lectura?.aviso, cita, tope: calcularTope(ficha),
    /** La ficha se guarda al empezar el turno: el tope se vuelve a leer con lo confirmado. */
    conFicha(vigente) { this.ficha = vigente ?? this.ficha; this.tope = calcularTope(this.ficha); }
  };
}
