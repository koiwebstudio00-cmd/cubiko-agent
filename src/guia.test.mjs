import assert from "node:assert/strict";
import test from "node:test";
import { guiaDeMartina } from "./guia.mjs";

test("la guía común no trae datos de ninguna inmobiliaria", () => {
  const guia = guiaDeMartina({ inmobiliaria: "Ejemplo" });
  assert.doesNotMatch(guia, /lamelas|chaumont|tucum|yerba buena|tafi|undefined|null/i);
  assert.match(guia, /Sos Martina, asistente virtual de Ejemplo\./);
  assert.match(guia, /requisitos para alquilar son de cada propiedad/);
  assert.ok(guia.length < 20000, String(guia.length));
});

test("cada inmobiliaria cambia lo básico sin perder las reglas", () => {
  const guia = guiaDeMartina({ inmobiliaria: "Núcleo", presentacion: "asistente de José", ciudad: "Villa Real", quien_atiende: "José",
    tono: "Formal", faq: "Atendemos de 9 a 18.", instructions: "Tratá de usted." });
  assert.match(guia, /Sos Martina, asistente de José\. Trabajás para la inmobiliaria Núcleo\./);
  assert.match(guia, /La localidad principal es Villa Real/);
  assert.match(guia, /Te lo confirma José/);
  assert.match(guia, /la define el propietario y te la confirma José/);
  assert.match(guia, /Tratá de usted/);
  assert.match(guia, /Sin un pase confirmado nunca digas/);
  assert.match(guia, /decí que sos una asistente virtual/);
});
