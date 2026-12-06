#!/usr/bin/env node
import manifest from "../package.json" with { type: "json" };

if (process.argv.length === 3 && process.argv[2] === "--version") {
  console.log(manifest.version);
} else {
  console.error("Usage: latchmap --version");
  process.exitCode = 2;
}
