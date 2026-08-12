import "dotenv/config";

import { drizzle } from "drizzle-orm/node-sqlite";

const databaseFile =
  process.env.DB_FILE_NAME ?? "../data/ericos.db";

export function createDatabase(
  fileName: string,
) {
  const database = drizzle(fileName);

  database.$client.exec("PRAGMA foreign_keys = ON");
  database.$client.exec("PRAGMA busy_timeout = 5000");

  return database;
}

export type EricOSDatabase = ReturnType<
  typeof createDatabase
>;

let defaultDatabase: EricOSDatabase | null = null;

export function getDatabase() {
  defaultDatabase ??=
    createDatabase(databaseFile);

  return defaultDatabase;
}
