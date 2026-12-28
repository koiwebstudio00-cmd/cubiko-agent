import { modelos, revisarModelos } from "./modelos.mjs";
import { createAgentService } from "./service.mjs";

const server = createAgentService({
  secret: process.env.AGENT_SERVICE_SECRET,
  backendApiUrl: process.env.BACKEND_API_URL
});
const port = Number(process.env.PORT || 3100);
server.listen(port, "0.0.0.0", () => {
  console.log(`Servicio del agente escuchando en ${port}`);
  console.log(`Modelos: ${Object.entries(modelos).map(([uso, modelo]) => `${uso} ${modelo()}`).join(", ")}`);
});
for (const aviso of await revisarModelos()) console.warn(`[modelos] ${aviso}`);
