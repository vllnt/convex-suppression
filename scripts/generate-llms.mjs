import console from "node:console";
import { existsSync, readFileSync } from "node:fs";

// Keep the legacy command as a read-only check of the maintained discovery index.
// llms.txt ships in the npm tarball, so local links are `./` relative and resolve
// to the installed version; scripts/package-contents.test.mjs checks they ship.
const index = readFileSync("llms.txt", "utf8");
if (!index.startsWith("# @vllnt/convex-suppression\n")) {
  throw new Error("llms.txt must start with the package heading");
}
if (!index.includes("(https://oss.vllnt.com/llms.txt)")) {
  throw new Error(
    "llms.txt must link the ecosystem index https://oss.vllnt.com/llms.txt",
  );
}
Array.from(index.matchAll(/\]\(([^)]+)\)/g), ([, target]) => String(target))
  .filter((target) => !/^(?:https?:|#)/.test(target))
  .forEach((target) => {
    if (!target.startsWith("./")) {
      throw new Error(`llms.txt local link must start with ./: ${target}`);
    }
    if (!existsSync(target.replace(/#.*/su, ""))) {
      throw new Error(`Missing llms.txt link target: ${target}`);
    }
  });
console.info("Validated maintained llms.txt (no files generated)");
