import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/node-sqlite/migrator";

import type { EricOSDatabase } from "./client.js";

export const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

export function migrateDatabase(
  database: EricOSDatabase,
  folder = migrationsFolder,
) {
  return migrate(database, {
    migrationsFolder: folder,
  });
}
