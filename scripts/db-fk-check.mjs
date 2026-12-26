#!/usr/bin/env node
// Boots the TypeScript checker with Node's native type stripping (Node >= 24).
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const target = pathToFileURL(
  resolve(import.meta.dirname, "../packages/db/src/scripts/db-fk-check.ts"),
).href;
await import(target);
