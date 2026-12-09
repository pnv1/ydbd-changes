// Build a standalone copy for a presentation, without a local server or network.
import { readFile, writeFile } from "node:fs/promises";

const output = process.argv[2];
if (!output) throw new Error("Usage: node scripts/export-demo.mjs OUTPUT.html");
const read = file => readFile(new URL("../" + file, import.meta.url), "utf8");
const files = ["current-state.json", "proposed-state.json", "target-state.json",
  "command-notes.json", "client-current.json", "client-plan.json", "command-help.json", "tracker-links.json"];
const data = Object.fromEntries(await Promise.all(files.map(async file => [file, JSON.parse(await read(file))])));
const [template, css, app] = await Promise.all(["index.html", "styles.css", "app.js"].map(read));
const html = template
  .replace('<link rel="stylesheet" href="styles.css">', () => "<style>" + css + "</style>")
  .replace('<script src="app.js" defer></script>', () =>
    '<script type="application/json" id="diff-data">' + JSON.stringify(data).replaceAll("<", "\\u003c") +
    "</script>\n<script>" + app.replace(/<\/script/gi, "<\\/script") + "</script>");
await writeFile(output, html, { flag: "wx" });
