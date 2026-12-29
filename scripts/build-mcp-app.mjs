import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('../web/dist/', import.meta.url));
const out = fileURLToPath(new URL('../server/dist/mcp-app/', import.meta.url));
const logo = 'data:image/svg+xml;base64,' + readFileSync(join(web, 'pipeline.svg')).toString('base64');
const host = `<script>window.__GLASSPIPE_HOST__ = { mode: 'mcp-app', logo: '${logo}' };</script>`;

// Only the flat, local Vite output is supported. Fail the build rather than ship a
// widget whose CSS, dynamic chunks or fonts need access to the host's network.
function asset(url) {
  if (!/^(?:\.\/|\/)?assets\/[\w.-]+\.(?:css|js)$/.test(url)) throw Error(`Unexpected viewer asset: ${url}`);
  return readFileSync(join(web, url), 'utf8');
}
const css = [];
const modules = [];
const shell = readFileSync(join(web, 'index.html'), 'utf8').replace(/<link\b[^>]*>|<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, (tag) => {
  if (/^<link/i.test(tag)) {
    if (/\brel=["']stylesheet["']/i.test(tag)) css.push(asset(tag.match(/\bhref=["']([^"']+)["']/i)?.[1]));
  } else {
    const src = tag.match(/\bsrc=["']([^"']+)["']/i)?.[1];
    modules.push(asset(src));
  }
  return '';
});
if (modules.length !== 1 || !css.length || !shell.includes('</head>')) throw Error('Expected one Vite module and styles');
const styles = css.join('\n').replace(/<\/style/gi, (s) => '<\\/' + s.slice(2));
// Keep the HTML tokenizer out of script-data-escaped mode even for "<!--<script>".
const js = modules[0]
  .replaceAll('/pipeline.svg', logo)
  .replaceAll('<!--', '<\\!--')
  .replace(/<\/script/gi, (s) => '<\\/' + s.slice(2));
if (/@import\b|url\(\s*["']?(?!data:|#)[^"'\s]/i.test(styles) || /\bimport\s*[("'{*]/.test(js)) {
  throw Error('Viewer has a non-inlined dependency');
}
// Callback replacement keeps JavaScript replacement patterns like $& literal.
const html = shell.replace('</head>', () => `${host}\n<style>${styles}</style>\n<script type="module">${js}</script>\n</head>`);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'viewer.html'), html);
