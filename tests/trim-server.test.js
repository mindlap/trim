import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const SERVER = resolve('servers/trim-server.js');

async function callTool(cwd, name, args) {
  const child = spawn(process.execPath, [SERVER], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  child.stdin.end();
  const code = await new Promise((resolveExit, reject) => {
    child.on('error', reject);
    child.on('close', resolveExit);
  });
  assert.equal(code, 0, stderr);
  const frames = stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const response = frames.find(f => f.id === 2);
  assert.ok(response, stdout);
  if (response.error) assert.fail(response.error.message);
  return response.result.content.map(c => c.text).join('\n');
}

test('Search expands exact directory paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  await mkdir(join(dir, 'agents'));
  await writeFile(join(dir, 'agents', 'a.md'), 'alpha\n');
  await writeFile(join(dir, 'agents', 'b.md'), 'beta\n');

  const out = await callTool(dir, 'Search', {
    file_glob_patterns: ['agents'],
    output_mode: 'file_paths_only',
  });
  assert.match(out, /agents\/a\.md/);
  assert.match(out, /agents\/b\.md/);
});

test('Search path scopes results to the requested subdirectory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  await mkdir(join(dir, 'nested'));
  await writeFile(join(dir, 'outside.md'), 'target outside\n');
  await writeFile(join(dir, 'nested', 'inside.md'), 'target inside\n');

  const out = await callTool(dir, 'Search', {
    path: 'nested',
    file_glob_patterns: ['**/*.md'],
    output_mode: 'file_paths_only',
  });
  assert.match(out, /inside\.md/);
  assert.doesNotMatch(out, /outside\.md/);
});

test('Search type filters by extension without a leading dot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  await writeFile(join(dir, 'app.ts'), 'const target = true;\n');
  await writeFile(join(dir, 'app.js'), 'const target = true;\n');

  const out = await callTool(dir, 'Search', {
    file_glob_patterns: ['**/*.{ts,js}'],
    type: 'ts',
    output_mode: 'file_paths_only',
  });
  assert.match(out, /app\.ts/);
  assert.doesNotMatch(out, /app\.js/);
});

test('Search type filters by extension with a leading dot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  await writeFile(join(dir, 'app.ts'), 'const target = true;\n');
  await writeFile(join(dir, 'app.js'), 'const target = true;\n');

  const out = await callTool(dir, 'Search', {
    file_glob_patterns: ['**/*.{ts,js}'],
    type: '.ts',
    output_mode: 'file_paths_only',
  });
  assert.match(out, /app\.ts/);
  assert.doesNotMatch(out, /app\.js/);
});

test('Search lines_before includes preceding context lines', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  await writeFile(join(dir, 'context.txt'), [
    'line 1',
    'line 2',
    'line 3 before',
    'line 4 before',
    'line 5 target',
    'line 6 after',
    'line 7 after',
    'line 8',
  ].join('\n'));

  const out = await callTool(dir, 'Search', {
    file_glob_patterns: ['context.txt'],
    content_regex: 'line 5 target',
    lines_before: 2,
  });
  assert.match(out, /3:line 3 before/);
  assert.match(out, /4:line 4 before/);
  assert.match(out, /5:line 5 target/);
  assert.doesNotMatch(out, /2:line 2/);
  assert.doesNotMatch(out, /6:line 6 after/);
});

test('Search lines_after includes following context lines', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  await writeFile(join(dir, 'context.txt'), [
    'line 1',
    'line 2',
    'line 3 before',
    'line 4 before',
    'line 5 target',
    'line 6 after',
    'line 7 after',
    'line 8',
  ].join('\n'));

  const out = await callTool(dir, 'Search', {
    file_glob_patterns: ['context.txt'],
    content_regex: 'line 5 target',
    lines_after: 2,
  });
  assert.doesNotMatch(out, /4:line 4 before/);
  assert.match(out, /5:line 5 target/);
  assert.match(out, /6:line 6 after/);
  assert.match(out, /7:line 7 after/);
  assert.doesNotMatch(out, /8:line 8/);
});

test('Search outline returns structural lines for broad reads', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  await mkdir(join(dir, 'src'));
  await writeFile(join(dir, 'src', 'api.js'), [
    "import { readFile } from 'node:fs/promises';",
    'const privateValue = 1;',
    'export function handler(req) {',
    '  const local = privateValue + req.id;',
    '  return local;',
    '}',
  ].join('\n'));

  const out = await callTool(dir, 'Search', {
    file_glob_patterns: ['src'],
    output_mode: 'outline',
  });
  assert.match(out, /1:import/);
  assert.match(out, /3:export function handler/);
  assert.doesNotMatch(out, /local = privateValue/);
});

test('Search multiline regex can match across lines', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  await writeFile(join(dir, 'config.js'), 'export const cfg = {\n  enabled: true,\n};\n');

  const out = await callTool(dir, 'Search', {
    file_glob_patterns: ['config.js'],
    content_regex: 'cfg\\s*=\\s*\\{\\s*enabled',
    multiline: true,
  });
  assert.match(out, /1:export const cfg/);
  assert.match(out, /2:  enabled: true/);
});

test('Search file_limit applies after content filtering', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  await writeFile(join(dir, 'a.js'), 'const a = 1;\n');
  await writeFile(join(dir, 'b.js'), 'const target = true;\n');

  const out = await callTool(dir, 'Search', {
    file_glob_patterns: ['*.js'],
    content_regex: 'target',
    file_limit: 1,
  });
  assert.doesNotMatch(out, /a\.js/);
  assert.match(out, /b\.js/);
});

test('Search response budget stops oversized output with refinement hint', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  await writeFile(join(dir, 'big.js'), `${'x'.repeat(1000)}\n`);

  const out = await callTool(dir, 'Search', {
    file_glob_patterns: ['big.js'],
    response_char_budget: 350,
  });
  assert.match(out, /Search output budget reached/);
});

test('Edit failed old_string on missing file does not create an empty file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  const target = join(dir, 'missing.js');
  const out = await callTool(dir, 'Edit', {
    edits: [{ file_path: 'missing.js', old_string: 'nope', new_string: 'yes' }],
  });
  assert.match(out, /old_string not found/);
  assert.equal(existsSync(target), false);
});

test('Edit supports line-range replacement without old_string', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  const target = join(dir, 'file.js');
  await writeFile(target, 'one\ntwo\nthree\nfour\n');

  const out = await callTool(dir, 'Edit', {
    edits: [{ file_path: 'file.js#2-3', new_string: 'TWO\nTHREE\n' }],
  });
  assert.match(out, /range replaced/);
  assert.equal(await readFile(target, 'utf8'), 'one\nTWO\nTHREE\nfour\n');
});

test('Edit no-op replacement leaves mtime unchanged', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-test-'));
  const target = join(dir, 'same.js');
  await writeFile(target, 'same\n');
  const before = (await stat(target)).mtimeMs;
  await new Promise(r => setTimeout(r, 20));

  const out = await callTool(dir, 'Edit', {
    edits: [{ file_path: 'same.js', old_string: 'same', new_string: 'same' }],
  });
  const after = (await stat(target)).mtimeMs;
  assert.match(out, /replacement identical/);
  assert.equal(after, before);
});
