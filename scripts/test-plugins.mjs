import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const build = 'scripts/build-plugins.mjs';
const codex = 'plugins/codex/glasspipe';
const claude = 'plugins/claude/glasspipe';
const agy = 'plugins/antigravity/glasspipe';
const skill = 'skills/glasspipe/SKILL.md';
const icon = 'web/public/pipeline.svg';
const read = (file) => readFileSync(join(root, file));
const digest = (file) => createHash('sha256').update(read(file)).digest('hex');
const { version } = JSON.parse(read('cli/package.json'));
const pluginId = 'glasspipe@glasspipe-tools';

// Check the frozen file and field allowlists independently of the generator.
function json(file) {
  const text = read(file).toString();
  const value = JSON.parse(text);
  assert.equal(text, JSON.stringify(value, null, 2) + '\n', file);
  return value;
}
function files(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = prefix + entry.name;
    if (entry.isDirectory()) return files(join(dir, entry.name), `${path}/`);
    assert(entry.isFile(), `Not a regular file: ${path}`);
    return path;
  });
}
const codexFiles = ['plugin.json', 'mcp.json', skill];
function structure() {
  for (const [dir, expected] of [
    [codex, codexFiles],
    [claude, ['.claude-plugin/plugin.json', '.claude-plugin/icon.svg', '.mcp.json', 'README.md', skill]],
    [agy, ['plugin.json', 'mcp_config.json', 'assets/logo.svg', skill]],
  ]) {
    assert(lstatSync(join(root, dir)).isDirectory());
    assert.deepEqual(files(join(root, dir)).sort(), [...expected].sort(), dir);
    assert.equal(digest(`${dir}/${skill}`), digest(skill), `${dir} skill SHA-256`);
  }
  assert(read(`${agy}/assets/logo.svg`).equals(read(icon)));
  assert(read(`${claude}/.claude-plugin/icon.svg`).equals(read(icon)));
  const readme = read(`${claude}/README.md`).toString();
  assert(readme.trim().split(/\s+/).length >= 40 && readme.includes('glasspipe setup'));

  const name = 'glasspipe';
  const author = { name: 'Glasspipe' };
  const repository = 'https://github.com/DilzatAzat/glasspipe';
  const marketplace = 'glasspipe-tools';
  const manifest = json(`${codex}/plugin.json`);
  const { description } = manifest;
  assert(typeof description === 'string' && description.trim());
  const base = { name, version, description };
  const command = { command: 'glasspipe', args: ['mcp'] };
  const mcp = { mcpServers: { glasspipe: command } };
  assert.deepEqual(json('.agents/plugins/marketplace.json'), {
    name: marketplace,
    plugins: [{
      name, source: { source: 'local', path: `./${codex}` },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity',
    }],
  });
  assert.deepEqual(manifest, { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', ...base });
  assert.deepEqual(json(`${codex}/mcp.json`), {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: { glasspipe: { type: 'stdio', ...command } },
  });
  const claudePlugin = { ...base, author, repository, license: 'MIT' };
  assert.deepEqual(json('.claude-plugin/marketplace.json'), {
    name: marketplace, owner: author, metadata: { description },
    plugins: [{ ...claudePlugin, source: `./${claude}` }],
  });
  assert.deepEqual(json(`${claude}/.claude-plugin/plugin.json`), claudePlugin);
  assert.deepEqual(json(`${claude}/.mcp.json`), mcp);
  assert.deepEqual(json(`${agy}/plugin.json`), {
    ...base, displayName: 'Glasspipe', author, repository, logo: 'assets/logo.svg',
  });
  assert.deepEqual(json(`${agy}/mcp_config.json`), mcp);
  console.log('PASS plugin trees, regular files, JSON schemas, CLI version, icons and skill SHA-256');
}

const home = realpathSync(mkdtempSync(join(tmpdir(), 'glasspipe-plugins-')));
const bin = join(home, 'bin');
// Allowlist rather than inherit any client-specific config, credentials or session variables.
const env = {
  HOME: home, USERPROFILE: home, TMPDIR: home,
  CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  PATH: bin + delimiter + process.env.PATH,
  GLASSPIPE_CLI: join(root, 'cli/bin/glasspipe.mjs'),
};
function run(cmd, args, cwd = root, reject = null) {
  const { status, error, stdout, stderr } = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 60000 });
  if (error) throw error;
  const label = [cmd, ...args].join(' ');
  if (reject) {
    assert(status > 0 && stderr.includes(reject), `Expected rejection for ${reject}: ${stdout}${stderr}`);
    console.log(`PASS rejected ${reject}`);
  } else {
    assert.equal(status, 0, `${label}\n${stdout}${stderr}`);
  }
  return stdout;
}
const report = (cmd, ...args) => JSON.parse(run(cmd, ['plugin', ...args, '--json']));

function validators() {
  for (const target of ['.', `./${claude}`]) {
    const result = report('claude', 'validate', '--strict', target);
    assert(result.success && result.strict);
    assert.deepEqual(result.manifest.errors, []);
    assert.deepEqual(result.manifest.warnings, []);
    // Directory findings (e.g. missing icon) do not affect Claude's strict exit code.
    assert.deepEqual(result.directory?.findings.filter((f) => ['error', 'warning'].includes(f.severity)) ?? [], []);
    console.log(`PASS claude plugin validate --strict ${target} (0 errors, 0 warnings)`);
  }

  const market = report('codex', 'marketplace', 'add', resolve(root));
  assert.equal(market.marketplaceName, 'glasspipe-tools');
  assert.equal(realpathSync(market.installedRoot), realpathSync(root));
  const entry = report('codex', 'list', '--available').available.find((p) => p.pluginId === pluginId);
  assert(entry && !entry.installed && entry.version === version, `Missing available ${pluginId} ${version}`);
  assert.equal(realpathSync(entry.source.path), realpathSync(join(root, codex)));
  const installed = report('codex', 'add', pluginId);
  assert.equal(installed.pluginId, pluginId);
  assert.equal(installed.version, version);
  const cache = join(env.CODEX_HOME, 'plugins/cache/glasspipe-tools/glasspipe', version);
  assert.equal(realpathSync(installed.installedPath), cache);
  assert.deepEqual(files(cache).sort(), [...codexFiles].sort());
  for (const path of codexFiles) assert(readFileSync(join(cache, path)).equals(read(`${codex}/${path}`)), path);
  console.log(`PASS codex marketplace add → list --available → add ${pluginId} (3 cached files identical)`);

  const result = report('agy', 'validate', '--strict', `./${agy}`);
  assert.deepEqual(result.findings.filter((f) => ['error', 'warning'].includes(f.severity)), []);
  assert.equal(result.components.skills, 1);
  assert.equal(result.components.mcpServers, 1);
  assert.equal(result.components.hooks, 0);
  console.log(`PASS agy plugin validate --strict ./${agy} (0 errors, 0 warnings)`);
}

function driftTests() {
  const copy = join(home, 'fixture');
  for (const path of [build, 'cli/package.json', skill, icon]) {
    mkdirSync(dirname(join(copy, path)), { recursive: true });
    copyFileSync(join(root, path), join(copy, path));
  }
  const check = (reason) => run(process.execPath, [build, '--check'], copy, reason);
  run(process.execPath, [build], copy);
  check();
  const target = `${codex}/${skill}`;
  appendFileSync(join(copy, target), 'drift');
  check('Skill SHA-256 mismatch');
  unlinkSync(join(copy, target));
  symlinkSync(join(copy, skill), join(copy, target)); // Identical bytes, outside the plugin root.
  check(`not a link: ${target}`);
  unlinkSync(join(copy, target));
  copyFileSync(join(copy, skill), join(copy, target));
  const extra = `${claude}/.claude-plugin/stray.log`;
  writeFileSync(join(copy, extra), 'ignored by git');
  check(`Unexpected plugin entry: ${extra}`);
  unlinkSync(join(copy, extra));
  appendFileSync(join(copy, agy, 'mcp_config.json'), '\n');
  check(`Plugin drift: ${agy}/mcp_config.json`);
  run(process.execPath, [build], copy);
  writeFileSync(join(copy, 'cli/package.json'), JSON.stringify({ version: `${version}-test` }));
  check(`Expected CLI version ${version}-test`);
  run(process.execPath, [build], copy);
  check();
}

try {
  mkdirSync(env.CODEX_HOME);
  mkdirSync(bin);
  writeFileSync(join(bin, 'glasspipe'), '#!/bin/sh\nexec node "$GLASSPIPE_CLI" "$@"\n', { mode: 0o700 });
  console.log(run(process.execPath, [build, '--check']).trim());
  structure();
  validators();
  driftTests();
} finally {
  rmSync(home, { recursive: true, force: true });
}
