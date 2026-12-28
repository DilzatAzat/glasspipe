import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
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
const claudeFiles = ['.claude-plugin/plugin.json', '.claude-plugin/icon.svg', '.mcp.json', 'README.md', skill];
function structure() {
  const managed = ['.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json'];
  for (const [dir, expected] of [
    [codex, codexFiles],
    [claude, claudeFiles],
    [agy, ['plugin.json', 'mcp_config.json', 'assets/logo.svg', skill]],
  ]) {
    assert(lstatSync(join(root, dir)).isDirectory());
    assert.deepEqual(files(join(root, dir)).sort(), [...expected].sort(), dir);
    assert.equal(digest(`${dir}/${skill}`), digest(skill), `${dir} skill SHA-256`);
    managed.push(...expected.map((file) => `${dir}/${file}`));
  }
  assert.equal(managed.length, 14);
  const index = run('git', ['ls-files', '-s', '--', ...managed]).trimEnd().split('\n');
  const tracked = index.map((line) => {
    assert.match(line, /^100644 [0-9a-f]+ 0\t/, `Expected stage 0 and mode 100644: ${line}`);
    return line.split('\t')[1];
  });
  assert.deepEqual(tracked.sort(), managed.sort(), 'All managed paths must be tracked');
  // Without --no-index, Git skips tracked paths even if they match an ignore rule.
  const ignored = spawnSync('git', ['check-ignore', '--no-index', '--', ...managed], { cwd: root, encoding: 'utf8' });
  if (ignored.error) throw ignored.error;
  assert.equal(ignored.status, 1, `git check-ignore: ${ignored.stdout}${ignored.stderr}`);
  assert.equal(ignored.stdout, '');
  console.log('PASS Git index: 14 tracked files, mode 100644, none ignored');

  assert(read(`${agy}/assets/logo.svg`).equals(read(icon)));
  assert(read(`${claude}/.claude-plugin/icon.svg`).equals(read(icon)));
  const readme = read(`${claude}/README.md`).toString();
  assert(readme.trim().split(/\s+/).length >= 40 && readme.includes('glasspipe setup'));
  for (const cmd of ['npm install -g glasspipe', 'claude plugin marketplace add ./', `claude plugin install ${pluginId}`])
    assert(readme.includes('`' + cmd + '`'), `Missing README command: ${cmd}`);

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
};
function checkClients() {
  for (const cmd of ['claude', 'codex', 'agy']) {
    const result = spawnSync(cmd, ['--version'], { cwd: home, env, encoding: 'utf8', timeout: 15000 });
    if (result.error?.code === 'ENOENT') throw Error(`BLOCKED: missing ${cmd} on PATH`);
    if (result.error || result.status !== 0)
      throw Error(`BLOCKED: ${cmd} --version failed: ${result.error?.message ?? result.stderr}`);
    console.log(`PASS ${cmd} available: ${result.stdout.trim()}`);
  }
}
function run(cmd, args, cwd = root, reject = null) {
  const { status, error, stdout, stderr } = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 60000 });
  if (error) throw error;
  const label = [cmd, ...args].join(' ');
  if (reject) {
    assert(status > 0 && stderr.includes(reject), `Expected rejection for ${reject}: ${stdout}${stderr}`);
    console.log(`PASS rejected ${args.slice(1).join(' ') || 'build'}: ${reject}`);
  } else {
    assert.equal(status, 0, `${label}\n${stdout}${stderr}`);
  }
  return stdout;
}
const report = (cmd, ...args) => JSON.parse(run(cmd, ['plugin', ...args, '--json']));

function checkCache(clientHome, installedPath, dir, expected) {
  const cache = join(clientHome, 'plugins/cache/glasspipe-tools/glasspipe', version);
  assert.equal(realpathSync(installedPath), cache);
  assert.deepEqual(files(cache).sort(), [...expected].sort());
  for (const path of expected) assert(readFileSync(join(cache, path)).equals(read(`${dir}/${path}`)), path);
}

function validators() {
  for (const args of [['.'], [`./${claude}`], ['--profile', 'directory', `./${claude}`]]) {
    const result = report('claude', 'validate', '--strict', ...args);
    assert(result.success && result.strict);
    assert.deepEqual(result.manifest.errors, []);
    assert.deepEqual(result.manifest.warnings, []);
    if (args.includes('--profile')) {
      assert.equal(result.directory.profile, 'directory');
      assert.equal(result.directory.incomplete, false);
      assert.equal(result.directory.failure, null);
    }
    assert.deepEqual(result.directory?.findings.filter((f) => ['error', 'warning'].includes(f.severity)) ?? [], []);
    console.log(`PASS claude plugin validate --strict ${args.join(' ')} (0 errors, 0 warnings)`);
  }

  run('claude', ['plugin', 'marketplace', 'add', './']);
  run('claude', ['plugin', 'install', pluginId]);
  const registry = JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, 'plugins/installed_plugins.json')));
  const plugin = registry.plugins[pluginId]?.find((p) => p.scope === 'user');
  assert.equal(plugin?.version, version);
  checkCache(env.CLAUDE_CONFIG_DIR, plugin.installPath, claude, claudeFiles);
  console.log(`PASS claude marketplace add ./ → install ${pluginId} (5 cached files identical)`);

  const market = report('codex', 'marketplace', 'add', resolve(root));
  assert.equal(market.marketplaceName, 'glasspipe-tools');
  assert.equal(realpathSync(market.installedRoot), realpathSync(root));
  const entry = report('codex', 'list', '--available').available.find((p) => p.pluginId === pluginId);
  assert(entry && !entry.installed && entry.version === version, `Missing available ${pluginId} ${version}`);
  assert.equal(realpathSync(entry.source.path), realpathSync(join(root, codex)));
  const installed = report('codex', 'add', pluginId);
  assert.equal(installed.pluginId, pluginId);
  assert.equal(installed.version, version);
  checkCache(env.CODEX_HOME, installed.installedPath, codex, codexFiles);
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
  const at = (path) => join(copy, path);
  for (const path of [build, 'cli/package.json', skill, icon]) {
    mkdirSync(dirname(at(path)), { recursive: true });
    copyFileSync(join(root, path), at(path));
  }
  const check = (reason) => run(process.execPath, [build, '--check'], copy, reason);
  const rebuild = (reason) => run(process.execPath, [build], copy, reason);
  rebuild();
  check();
  for (const args of [['--unknown'], ['--check', 'extra']])
    run(process.execPath, [build, ...args], copy, 'Usage: node scripts/build-plugins.mjs');

  const target = `${codex}/${skill}`;
  appendFileSync(at(target), 'drift');
  check('Skill SHA-256 mismatch');
  unlinkSync(at(target));
  check(`Missing plugin file: ${target}`);
  rebuild();

  // A late preflight failure must not overwrite an earlier, deliberately stale output.
  const market = '.agents/plugins/marketplace.json';
  for (const link of [symlinkSync, linkSync]) {
    unlinkSync(at(target));
    link(at(skill), at(target)); // Same bytes as the expected file.
    check(`not a link: ${target}`);
    writeFileSync(at(market), '{}');
    rebuild(`not a link: ${target}`);
    assert.equal(readFileSync(at(market), 'utf8'), '{}', `${link.name}: partial write`);
    unlinkSync(at(target));
    rebuild();
    console.log(`PASS ${link.name} rejected before writing any file`);
  }
  for (const dir of ['plugins', '.agents']) {
    const saved = at(`${dir}.saved`);
    renameSync(at(dir), saved);
    symlinkSync(saved, at(dir), 'dir');
    check(`unsafe path: ${dir}`);
    rebuild(`unsafe path: ${dir}`);
    unlinkSync(at(dir));
    renameSync(saved, at(dir));
  }
  for (const extra of [`${claude}/.claude-plugin/stray.log`, '.agents/plugins/other.json', '.claude-plugin/plugin.json']) {
    writeFileSync(at(extra), '{}');
    check(`Unexpected plugin entry: ${extra}`);
    unlinkSync(at(extra));
  }
  const empty = `${agy}/assets/empty`;
  mkdirSync(at(empty));
  check(`Unexpected plugin entry: ${empty}`);
  rmSync(at(agy), { recursive: true });
  check(`Missing directory or unsafe path: ${agy}`);
  rebuild();

  for (const path of [market, `${agy}/mcp_config.json`]) {
    appendFileSync(at(path), '\n');
    check(`Plugin drift: ${path}`);
    rebuild();
  }
  for (const path of [`${codex}/plugin.json`, '.claude-plugin/marketplace.json', 'cli/package.json']) {
    writeFileSync(at(path), '{');
    check(`Invalid JSON: ${path}`);
    copyFileSync(join(root, path), at(path));
  }
  const setVersion = (version) => writeFileSync(at('cli/package.json'), JSON.stringify({ version }));
  setVersion(` ${version} `);
  check('Invalid version in cli/package.json');
  rebuild('Invalid version in cli/package.json');
  setVersion(`${version}-test`);
  check(`Expected CLI version ${version}-test`);
  rebuild();
  check();
  console.log('PASS rebuilt fixture without Git metadata');
}

try {
  mkdirSync(env.CODEX_HOME);
  mkdirSync(bin);
  // Only for agy's PATH check; this is not an MCP handshake or a CLI runtime test.
  writeFileSync(join(bin, 'glasspipe'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  checkClients();
  console.log(run(process.execPath, [build, '--check']).trim());
  structure();
  validators();
  driftTests();
} finally {
  rmSync(home, { recursive: true, force: true });
}
