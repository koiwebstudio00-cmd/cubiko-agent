import { createTextGenerator } from "./generator.mjs";

if (!process.env.OPENAI_API_KEY) {
  throw new Error("Falta OPENAI_API_KEY en agent-ia/.env");
}

const generate = createTextGenerator({
  model: process.env.OPENAI_MODEL || "gpt-5-mini",
  instructions: "Respondé en español con una sola frase breve. Esta es una prueba técnica."
});

const [reply] = await generate({
  context: {
    conversation: { bot_activo: true },
    resumen: null,
    mensajes: [{ rol: "lead", contenido: "Decí: conexión verificada." }]
  }
});

console.log(`OpenAI respondió: ${reply}`);
