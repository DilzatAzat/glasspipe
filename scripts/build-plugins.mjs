import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const check = process.argv[2] === '--check';
if (process.argv.length !== (check ? 3 : 2)) throw Error('Usage: node scripts/build-plugins.mjs [--check]');

const read = (path) => readFileSync(join(root, path));
const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
function parseJson(path, bytes) {
  try {
    return JSON.parse(bytes);
  } catch (error) {
    throw Error(`Invalid JSON: ${path} (${error.message})`);
  }
}
const version = parseJson('cli/package.json', read('cli/package.json'))?.version;
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version))
  throw Error('Invalid version in cli/package.json');
const skill = read('skills/glasspipe/SKILL.md');
const logo = read('web/public/pipeline.svg');
const name = 'glasspipe';
const description = 'Map user journeys and system architecture to source code, trace agent runs, and act on changes marked in Glasspipe.';
const author = { name: 'Glasspipe' };
const repository = 'https://github.com/DilzatAzat/glasspipe';
const marketplace = 'glasspipe-tools';
const claudePlugin = { name, version, description, author, repository, license: 'MIT' };
const command = { command: 'glasspipe', args: ['mcp'] };
const mcp = json({ mcpServers: { glasspipe: command } });
const readme = `# Glasspipe for Claude Code

Install the CLI with \`npm install -g glasspipe\` and make sure Claude Code
can find \`glasspipe\` on PATH. From the root of the Glasspipe checkout,
run \`claude plugin marketplace add ./\` and then
\`claude plugin install glasspipe@glasspipe-tools\`. Restart Claude Code.
The plugin starts \`glasspipe mcp\` over stdio. If you prefer a user-level
configuration instead of the plugin, preview \`glasspipe setup --dry-run\`
before running \`glasspipe setup\`. Use only one method per client.

Run \`glasspipe\` in your workspace to open the map. Ask Claude to map the
project using its absolute path, then select a step to inspect its source.
`;

const codex = 'plugins/codex/glasspipe';
const claude = 'plugins/claude/glasspipe';
const agy = 'plugins/antigravity/glasspipe';
const pluginDirs = [codex, claude, agy];
const managedDirs = [...pluginDirs, '.agents/plugins', '.claude-plugin'];
const outputs = new Map([
  ['.agents/plugins/marketplace.json', json({
    name: marketplace,
    plugins: [{
      name,
      source: { source: 'local', path: `./${codex}` },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Productivity',
    }],
  })],
  [`${codex}/plugin.json`, json({
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name, version, description,
  })],
  [`${codex}/mcp.json`, json({
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: { glasspipe: { type: 'stdio', ...command } },
  })],
  ['.claude-plugin/marketplace.json', json({
    name: marketplace,
    owner: author,
    metadata: { description },
    plugins: [{ name, source: `./${claude}`, ...claudePlugin }],
  })],
  [`${claude}/.claude-plugin/plugin.json`, json(claudePlugin)],
  // Only suppresses the local ICON_MISSING warning; not a Claude directory listing icon.
  [`${claude}/.claude-plugin/icon.svg`, logo],
  [`${claude}/.mcp.json`, mcp],
  [`${claude}/README.md`, Buffer.from(readme)],
  [`${agy}/plugin.json`, json({
    name, displayName: 'Glasspipe', version, description, author, repository, logo: 'assets/logo.svg',
  })],
  [`${agy}/mcp_config.json`, mcp],
  [`${agy}/assets/logo.svg`, logo],
]);
for (const dir of pluginDirs) outputs.set(`${dir}/skills/glasspipe/SKILL.md`, skill);

// Inspect every ancestor before descending, including the shared marketplace parents.
// Never follow a link when regenerating, or delete an unknown file to fix drift.
const dirs = new Set();
for (const path of outputs.keys()) {
  let dir = '';
  for (const part of path.split('/').slice(0, -1)) {
    dir = dir ? `${dir}/${part}` : part;
    dirs.add(dir);
  }
}
for (const dir of dirs) {
  const abs = join(root, dir);
  const stat = lstatSync(abs, { throwIfNoEntry: false });
  if (!stat && !check) continue;
  if (!stat?.isDirectory()) throw Error(`Missing directory or unsafe path: ${dir}`);
  if (!managedDirs.some((base) => dir === base || dir.startsWith(`${base}/`))) continue;
  for (const entry of readdirSync(abs)) {
    const path = `${dir}/${entry}`;
    if (!dirs.has(path) && !outputs.has(path)) throw Error(`Unexpected plugin entry: ${path}`);
  }
}

// Preflight every destination before creating directories or changing any output.
for (const path of outputs.keys()) {
  const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error(`Expected a regular file, not a link: ${path}`);
  if (check && !stat) throw Error(`Missing plugin file: ${path}`);
}

function checkOutput(path, expected) {
  const actual = read(path);
  if (expected === skill && sha256(actual) !== sha256(skill)) throw Error(`Skill SHA-256 mismatch: ${path}`);
  if (path.endsWith('.json')) {
    const data = parseJson(path, actual);
    if ((path.endsWith('/plugin.json') && data?.version !== version) ||
        (path === '.claude-plugin/marketplace.json' && data?.plugins?.[0]?.version !== version))
      throw Error(`Expected CLI version ${version}: ${path}`);
  }
  if (!actual.equals(expected)) throw Error(`Plugin drift: ${path} (run npm run build:plugins)`);
}

if (check) {
  for (const [path, expected] of outputs) checkOutput(path, expected);
} else {
  for (const dir of dirs) mkdirSync(join(root, dir), { recursive: true });
  for (const [path, expected] of outputs) writeFileSync(join(root, path), expected);
}
console.log(`${check ? 'Checked' : 'Built'} ${outputs.size} Glasspipe plugin files (v${version}).`);
