import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = (dir) => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
const cli = pkg('cli');
if (
  !isDeepStrictEqual(cli.dependencies, pkg('server').dependencies) ||
  !Object.keys(cli.dependencies).every((key) => cli.bundleDependencies.includes(key))
) {
  throw new Error('Sync cli dependencies and bundled dependencies with server before packing');
}
const dist = join(root, 'cli/dist');
rmSync(dist, { recursive: true, force: true });
for (const name of ['server', 'web', 'cli']) {
  const args = ['run', 'build', '--prefix', name];
  const npm = process.env.npm_execpath;
  execFileSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args, { cwd: root, stdio: 'inherit' });
}
execFileSync(process.execPath, [join(root, 'scripts/build-mcp-app.mjs')], { stdio: 'inherit' });
const mime = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain',
};
const manifest = 'glasspipe-manifest.json';
const files = [];
function copyTree(name, prefix = '') {
  const src = join(root, name, 'dist', prefix);
  mkdirSync(join(dist, name, prefix), { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name.endsWith('.map')) continue;
    const path = prefix + entry.name;
    if (name === 'server' && path === 'mcp-app') continue; // packaged beside web, not inside server
    if (entry.isDirectory()) {
      copyTree(name, path + '/');
      continue;
    }
    if (!entry.isFile()) throw new Error(`Unexpected build entry: ${path}`);
    if (name === 'web' && path === manifest) throw new Error(`Reserved asset name: ${manifest}`);
    const dest = join(dist, name, path);
    copyFileSync(join(src, entry.name), dest);
    if (name === 'web') {
      const data = readFileSync(dest);
      files.push({
        path,
        mime: mime[extname(path).toLowerCase()] ?? 'application/octet-stream',
        sha256: createHash('sha256').update(data).digest('hex'),
        size: data.length,
      });
    }
  }
}
copyTree('server');
copyTree('web');
const viewer = 'mcp-app/viewer.html';
const source = join(root, 'server/dist', viewer);
mkdirSync(join(dist, 'mcp-app'), { recursive: true });
copyFileSync(source, join(dist, viewer));
mkdirSync(join(dist, 'skills/glasspipe'), { recursive: true });
copyFileSync(join(root, 'skills/glasspipe/SKILL.md'), join(dist, 'skills/glasspipe/SKILL.md'));
copyFileSync(join(root, 'README.md'), join(root, 'cli/README.md'));
const write = (path, data) => writeFileSync(join(dist, path), JSON.stringify(data, null, 2) + '\n');
write(`web/${manifest}`, { files: files.sort((a, b) => a.path.localeCompare(b.path)) });
write('version.json', { version: cli.version, protocol: 1, state_schema: 1 });

// Check the published tree independently of the source traversal, including unexpected files.
const web = join(dist, 'web');
const listed = JSON.parse(readFileSync(join(web, manifest), 'utf8')).files.map((file) => file.path);
const actual = readdirSync(web, { recursive: true, withFileTypes: true })
  .filter((entry) => !entry.isDirectory())
  .map((entry) => relative(web, join(entry.parentPath, entry.name)).split(sep).join('/'))
  .filter((path) => path !== manifest);
if (!isDeepStrictEqual(listed.sort(), actual.sort())) throw new Error('Web manifest does not match release files');
const html = readFileSync(join(dist, viewer));
if (!html.length || !html.equals(readFileSync(source)) || !html.includes('window.__GLASSPIPE_HOST__'))
  throw new Error('Invalid MCP App release artifact');
