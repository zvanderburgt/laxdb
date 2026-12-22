#!/usr/bin/env node
// Embed each public listing's first response. The client revalidates it at startup.
// Always write the redirect targets, even on offline builds without database access.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHELL = join(ROOT, "dist/index.html");
const ENV_PATH = process.env.SUPABASE_ENV_FILE ?? join(ROOT, "data/supabase-env.txt");
// a scratch path: anything under functions-build/ would ship as a function
const TMP = join(ROOT, "node_modules/.cache/laxdb/bake-page.mjs");
const MARK = /<!--seed:start-->[\s\S]*?<!--seed:end-->/;
const check = process.argv.includes("--check");

const note = (line) => console.log(line);
const skip = (why) => {
  note(`seed: skipped — ${why}`);
  process.exit(0);
};

if (!existsSync(SHELL)) skip("dist/index.html does not exist (run the build first)");

const dir = join(ROOT, "dist/shells");
const pages = {
  home: {}, teams: {}, leagues: {}, coaches: {}, scores: {},
  leaders: { board: "2" }, history: {}, origins: { summary: "1" },
};
const fileFor = (name) => name === "home" ? SHELL : join(dir, name + ".html");
if (check) {
  for (const name of Object.keys(pages)) {
    const file = fileFor(name);
    const block = existsSync(file) ? readFileSync(file, "utf8").match(MARK)?.[0] : "";
    note(`seed: ${name} ${Buffer.byteLength(block ?? "")} bytes`);
  }
  process.exit(0);
}
const html = readFileSync(SHELL, "utf8").replace(MARK, "<!--seed:start--><!--seed:end-->");
mkdirSync(dir, { recursive: true });
for (const name of ["app", ...Object.keys(pages)]) writeFileSync(fileFor(name), html);
if (!MARK.test(html)) skip("dist/index.html has no seed markers");

/* ------------------------------- credentials ------------------------------- */

if (existsSync(ENV_PATH)) {
  for (const line of readFileSync(ENV_PATH, "utf8").split("\n")) {
    const hit = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (hit) process.env[hit[1]] ??= hit[2].trim();
  }
}
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) {
  skip("SUPABASE_URL / SUPABASE_SECRET_KEY are not set");
}

/* ---------------------------- the slice, from the handler ---------------------------- */

try {
  mkdirSync(dirname(TMP), { recursive: true });
  await build({
    entryPoints: [join(ROOT, "netlify/functions/page.ts")],
    outfile: TMP,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    external: ["node:*"],
    loader: { ".ttf": "binary", ".wasm": "binary" },
    logLevel: "error",
  });
  const { default: handler } = await import(pathToFileURL(TMP).href);
  for (const [name, query] of Object.entries(pages)) {
    const path = "/" + name;
    const key = "/data/page?" + new URLSearchParams({ path, ...query });
    try {
      const res = await handler(new Request("https://laxdb.invalid" + key));
      if (!res.ok) throw new Error("HTTP " + res.status);
      const text = await res.text();
      const data = JSON.parse(text);
      if (data.route !== path || data.error) throw new Error("invalid page response");
      const block = `<!--seed:start--><script id="laxdb-seed" type="application/json" data-key="${key.replaceAll("&", "&amp;")}">` +
        text.replaceAll("<", "\\u003c") + "</script><!--seed:end-->";
      writeFileSync(fileFor(name), html.replace(MARK, () => block));
      note(`seed: ${name} ${Buffer.byteLength(text)} bytes`);
    } catch (err) {
      note(`seed: skipped ${name} — ${err.message}`);
    }
  }
} catch (err) {
  skip(String(err?.message ?? err).split("\n")[0]);
}
