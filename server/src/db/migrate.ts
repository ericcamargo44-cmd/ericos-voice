import {
  getDatabase,
} from "./client.js";
import {
  migrateDatabase,
} from "./migrations.js";

migrateDatabase(getDatabase());

console.log("EricOS database migrations completed.");
