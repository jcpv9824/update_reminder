import { buildSqlConfigFromEnv } from "./sql";

// Azure loads the registration entry point once per worker. Reject invalid
// configuration before registering routes/timers, without doing I/O here.
buildSqlConfigFromEnv();
