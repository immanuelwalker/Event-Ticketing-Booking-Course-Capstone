import { loadConfig } from "./config.js";
import { createFullApp } from "./compose.js";
import { openDatabase } from "./db/connection.js";
import { createSqliteRepository } from "./repositories/sqlite.js";

// START HERE: `npm start` runs this file.

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error(`Cannot start: ${error.message}`);
  process.exit(1);
}

// The data lives in a file, so it is still there after a restart.
const db = openDatabase(config.databasePath);
const { server } = createFullApp({
  publicDir: config.publicDir,
  repo: createSqliteRepository({ db }),
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(
      `Cannot start: port ${config.port} is already in use. ` +
        `Stop the other program, or choose another port with the PORT variable.`,
    );
  } else {
    console.error(`Cannot start: ${error.message}`);
  }
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  const { port } = server.address(); // the real port (matters when PORT=0)
  console.log(`DevsAssemble is listening on http://${config.host}:${port}`);
  console.log(`Try http://${config.host}:${port}/health   (Ctrl+C to stop)`);
  console.log(`Data is stored in ${config.databasePath}`);
});

// Ctrl+C: stop accepting new requests, let current ones finish, then exit.
function shutDown() {
  console.log("\nShutting down...");
  server.close(() => {
    db.close();
    process.exit(0);
  });
  server.closeIdleConnections();
  setTimeout(() => {
    server.closeAllConnections(); // do not wait forever for slow clients
  }, 2000).unref();
}
process.on("SIGINT", shutDown);
process.on("SIGTERM", shutDown);