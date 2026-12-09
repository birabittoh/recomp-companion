import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const ID = "virtual:rcomp-ext";
const src = fileURLToPath(new URL("../src", import.meta.url));

/**
 * RCOMP_EXT_DIR holds a game's own pages: its index.ts(x) default exports an Extension
 * (src/ext.ts). It imports the module as `rcomp/<file>`; preact always comes from here, so
 * there is one copy. Without the folder the extension is empty.
 */
export function extPlugin(dir: string | undefined): Plugin {
  const root = dir ? resolve(dir) : undefined;
  const entry = root && ["index.tsx", "index.ts"].map((f) => join(root, f)).find((f) => existsSync(f));
  if (root && !entry) throw new Error(`RCOMP_EXT_DIR: no index.ts or index.tsx in ${root}`);
  return {
    name: "rcomp-ext",
    config() {
      return {
        resolve: { alias: [{ find: /^rcomp\//, replacement: `${src.replace(/\\/g, "/")}/` }], dedupe: ["preact"] },
        ...(root ? { server: { fs: { allow: [resolve(src, ".."), root] } } } : {}),
      };
    },
    resolveId(id) {
      if (id === ID) return entry ?? `\0${ID}`;
    },
    load(id) {
      if (id === `\0${ID}`) return "export default {};";
    },
  };
}
