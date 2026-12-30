/** The part of CHANGELOG.md for one version. Fails when the tag, the code and the notes disagree. */
import { readFileSync } from "node:fs";

const wanted = (process.argv[2] ?? "").replace(/^v/, "");
const code = /__version__ = "([^"]+)"/.exec(readFileSync("specter/__version__.py", "utf8"))?.[1];
const parts = readFileSync("CHANGELOG.md", "utf8").split(/^## /m).slice(1);
const notes = parts.find((part) => part.split(/\s/)[0] === wanted);
const stop = (text) => { console.error(text); process.exit(1); };

if (code !== wanted) stop(`The tag says ${wanted}, specter/__version__.py says ${code}.`);
if (!notes) stop(`CHANGELOG.md has no part that starts with "## ${wanted}".`);
console.log(notes.split("\n").slice(1).join("\n").trim());
