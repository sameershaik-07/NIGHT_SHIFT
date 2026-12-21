import { pathToFileURL } from "node:url";
import { createApp } from "./api.js";
import { createStore } from "./store.js";

export function startServer(options = {}) {
  const port = options.port ?? Number(process.env.PORT ?? 4310);
  const dataFile =
    options.dataFile ??
    process.env.DATA_FILE ??
    new URL("../data/tickets.json", import.meta.url).pathname;
  const store = options.store ?? createStore(dataFile);
  if (!options.store) {
    store.load();
  }
  const server = createApp(store, options);
  return new Promise((resolve) => {
    server.listen(port, () => {
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      console.log(`handover service listening on :${actualPort}`);
      resolve({ server, store, port: actualPort });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startServer();
}
