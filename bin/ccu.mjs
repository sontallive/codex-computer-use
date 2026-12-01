#!/usr/bin/env node
import { main } from "../src/cli.mjs";

main().catch((err) => {
  console.error(`Error: ${err?.message || String(err)}`);
  process.exitCode = 1;
});
