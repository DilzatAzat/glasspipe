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
  // The webview side of the bridge, built outside Vite.
  await build({
    ...common,
    platform: 'neutral',
    entryPoints: [join(here, '../../web/src/transport.ts')],
    outfile: join(here, 'test-dist/webTransport.cjs'),
    define: { 'import.meta.env': '{}' },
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
