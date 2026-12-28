// node esbuild.mjs          → dist/extension.cjs + media/web (from ../../web/dist)
// node esbuild.mjs --test   → test-dist/*.cjs (vscode-free modules for node --test)
import { build } from 'esbuild'
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const test = process.argv.includes('--test')
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node18', logLevel: 'warning' }

if (test) {
  rmSync(join(here, 'test-dist'), { recursive: true, force: true })
  await build({
    ...common,
    entryPoints: ['bridge', 'cli', 'html', 'pathGuard', 'workspace'].map((n) => join(here, 'src', `${n}.ts`)),
    outdir: join(here, 'test-dist'),
    outExtension: { '.js': '.cjs' },
    sourcemap: 'inline',
  })
  // Controller with `vscode` left external; tests supply a stub for it.
  await build({
    ...common,
    entryPoints: [join(here, 'src/Sidebar.ts')],
    outfile: join(here, 'test-dist/Sidebar.cjs'),
    external: ['vscode'],
    sourcemap: 'inline',
  })
  // The webview side of the bridge and the board session, built outside Vite.
  const web = (name, out) =>
    build({
      ...common,
      entryPoints: [join(here, `../../web/src/${name}.ts`)],
      outfile: join(here, `test-dist/${out}.cjs`),
      define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    })
  await web('transport', 'webTransport')
  await web('useBoards', 'webSession')
  await web('abort', 'webAbort')
  // App shell plus the static renderer in one bundle so both share a single React copy.
  await build({
    ...common,
    stdin: {
      contents:
        "export { HostNotice, HostStatePage } from './src/App'\n" +
        "export { renderToStaticMarkup } from 'react-dom/server'\n" +
        "export { createElement } from 'react'",
      resolveDir: join(here, '../../web'),
      loader: 'tsx',
    },
    outfile: join(here, 'test-dist/webApp.cjs'),
    jsx: 'automatic',
    loader: { '.css': 'empty', '.svg': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
  })
} else {
  rmSync(join(here, 'dist'), { recursive: true, force: true })
  await build({
    ...common,
    entryPoints: [join(here, 'src/extension.ts')],
    outfile: join(here, 'dist/extension.cjs'),
    external: ['vscode'],
    // ws loads these optional native addons only when installed; keep them out of the bundle.
    define: { 'process.env.WS_NO_BUFFER_UTIL': '"1"', 'process.env.WS_NO_UTF_8_VALIDATE': '"1"' },
    minify: true,
    sourcemap: false,
    legalComments: 'none',
  })
  copyWeb()
}

function copyWeb() {
  const source = join(here, '../../web/dist')
  const target = join(here, 'media/web')
  if (!existsSync(join(source, 'index.html'))) throw new Error('web/dist missing: run `npm run build --prefix web` first')
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  const walk = (from, to) => {
    for (const name of readdirSync(from)) {
      // Never ship source maps, dotfiles, or symlinks.
      if (name.startsWith('.') || /\.map$/i.test(name)) continue
      const src = join(from, name)
      const st = lstatSync(src)
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        mkdirSync(join(to, name), { recursive: true })
        walk(src, join(to, name))
      } else if (st.isFile()) cpSync(src, join(to, name))
    }
  }
  walk(source, target)
}
