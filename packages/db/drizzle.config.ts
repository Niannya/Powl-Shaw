import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/schema/index.ts",
  out: "./src/migrations",
  dbCredentials: {
    url: "file:./.local-data/local.db",
  },
  strict: true,
  verbose: true,
});
