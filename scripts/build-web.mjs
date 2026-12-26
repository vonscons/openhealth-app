// Builds the patient app for hosting into dist/: the page, its demo at /demo/, their bundles, manifests, style, fonts and icons, and nothing else.
//   npm run build:web
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const APP = join(ROOT, "web/vault");
const ICONS = ["icon.svg", "favicon.ico", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png"]; // drawn by scripts/icons.mjs
/** The main address, set only here. The hosted app starts nowhere else, because a passkey belongs to one address. See docs/deploy-vercel.md. */
export const SITE = "https://myopenhealth.vercel.app";
const LOCAL_AGENT = "connect-src http://127.0.0.1:8787;";

export async function buildWeb({ out = join(ROOT, "dist"), env = process.env, site = SITE } = {}) {
  await rm(out, { recursive: true, force: true });
  await mkdir(join(out, "fonts"), { recursive: true });

  await mkdir(join(out, "demo"));
  const pages = {};
  for (const name of ["index.html", "demo/index.html"]) {
    const page = await readFile(join(APP, name), "utf8");
    if (page.split(LOCAL_AGENT).length !== 2) throw new Error(`web/vault/${name} no longer has the expected connect-src`);
    await writeFile(join(out, name), pages[name] = page.replace(LOCAL_AGENT, "connect-src 'self';"));
  }
  for (const file of ["style.css", "installed.js", ...ICONS, "manifest.webmanifest", "demo/manifest.webmanifest"]) await cp(join(APP, file), join(out, file));
  for (const file of await readdir(join(APP, "fonts"))) if (/\.(woff2|txt)$/.test(file)) await cp(join(APP, "fonts", file), join(out, "fonts", file));

  const { metafile } = await build({
    entryPoints: { app: join(ROOT, "web/hosted.js"), "demo/demo": join(APP, "demo/demo.js"), reader: join(ROOT, "core/pdf/worker.js") }, outdir: join(out, "dist"), absWorkingDir: ROOT,
    loader: { ".pdf": "binary" }, bundle: true, format: "esm", minify: true, sourcemap: false, legalComments: "eof", metafile: true, logLevel: "warning",
    // The demo takes its frame from the app's page. It gets the hosted one.
    plugins: [{ name: "page", setup: (b) => b.onLoad({ filter: /[/\\]index\.html$/ }, () => ({ contents: pages["index.html"], loader: "text" })) }],
    // Only whether a key exists goes into the page, never the key. Vercel applies a changed setting with the next build.
    define: { OPENHEALTH_SITE: JSON.stringify(site), OPENHEALTH_HOSTED: "true", OPENHEALTH_ONLINE_MODEL: String(Boolean(env.ANTHROPIC_API_KEY)) },
  });
  return { out, sources: Object.keys(metafile.inputs) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { out } = await buildWeb();
  console.log(`Built ${out}`);
}
