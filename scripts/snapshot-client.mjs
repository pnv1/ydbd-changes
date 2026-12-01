// Regenerate client-current.json: node scripts/snapshot-client.mjs > client-current.json
// Optionally pass the path to the standalone ydb binary as the first argument.
import { execFileSync } from "node:child_process";

const binary = process.argv[2] || "ydb";
const run = arg => execFileSync(binary, [arg], { encoding: "utf8" }).trimEnd();
const lines = run("-hh").split(/\r?\n/);
const start = lines.indexOf("Subcommands:");
if (start < 0 || lines[start + 1] !== "ydb") throw new Error("Missing ydb command tree in -hh");

const commands = [];
const levels = [commands];
for (const line of lines.slice(start + 2)) {
  if (!line.trim()) break;
  const row = /^((?:│  |   )*)[├└]─ ([^\s]+)\s*(.*)$/.exec(line);
  if (!row) throw new Error("Unexpected command tree row: " + line);
  const [, indent, name, text] = row;
  const depth = indent.length / 3;
  if (depth >= levels.length) throw new Error("Missing parent for: " + line);
  levels.length = depth + 1;
  const aliasSuffix = / \(aliases: ([^)]+)\)$/.exec(text);
  const entry = {
    name,
    description: aliasSuffix ? text.slice(0, aliasSuffix.index) : text,
    aliases: aliasSuffix ? aliasSuffix[1].split(", ") : [],
    children: []
  };
  levels[depth].push(entry);
  levels.push(entry.children);
}
if (!commands.length) throw new Error("Empty ydb command tree");
const source = `${run("version")}, ydb -hh`;
process.stdout.write(JSON.stringify({ source, commands }, null, 2) + "\n");
