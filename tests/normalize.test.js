import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const SERVER = resolve('servers/trim-server.js');

// Like the harness in trim-server.test.js but returns { ok, text } so error
// frames can be asserted instead of failing the test.
async function callToolRaw(cwd, name, args) {
  const child = spawn(process.execPath, [SERVER], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  child.stdin.end();
  const code = await new Promise((res, rej) => { child.on('error', rej); child.on('close', res); });
  assert.equal(code, 0, stderr);
  const frames = stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const response = frames.find(f => f.id === 2);
  assert.ok(response, stdout);
  if (response.error) return { ok: false, text: response.error.message };
  return { ok: true, text: response.result.content.map(c => c.text).join('\n') };
}

test('Search unwraps a mistaken queries wrapper and glob alias', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-norm-'));
  await writeFile(join(dir, 'a.tsx'), 'const shimmer = 1;\n');
  const r = await callToolRaw(dir, 'Search', {
    queries: JSON.stringify([{ pattern: 'shimmer', glob: '**/*.tsx', output_mode: 'file_paths_only' }]),
  });
  assert.ok(r.ok, r.text);
  assert.match(r.text, /a\.tsx/);
});

test('Search merges a multi-item queries array into one flat query', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-norm-'));
  await mkdir(join(dir, 'src'));
  await writeFile(join(dir, 'src', 'a.ts'), 'const shimmer = 1;\n');
  await writeFile(join(dir, 'lib.ts'), 'const shimmer = 2;\n');
  const r = await callToolRaw(dir, 'Search', {
    queries: [
      { glob: 'src/**/*.ts', output_mode: 'file_paths_only' },
      { glob: '*.ts' },
    ],
  });
  assert.ok(r.ok, r.text);
  assert.match(r.text, /src\/a\.ts/);
  assert.match(r.text, /lib\.ts/);
});

test('Search refuses to silently merge queries with conflicting content_regex', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-norm-'));
  await writeFile(join(dir, 'a.py'), 'foo_marker = 1\n');
  await writeFile(join(dir, 'b.js'), 'bar_marker = 1\n');
  const r = await callToolRaw(dir, 'Search', {
    queries: [
      { glob: '*.py', pattern: 'foo_marker' },
      { glob: '*.js', pattern: 'bar_marker' },
    ],
  });
  assert.equal(r.ok, false);
  assert.match(r.text, /different values for "pattern"/);
});

test('Search accepts a top-level query alias for content_regex', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-norm-'));
  await writeFile(join(dir, 'e.ts'), 'export const glow = true;\n');
  const r = await callToolRaw(dir, 'Search', {
    file_glob_patterns: ['**/*.ts'], query: 'glow', mode: 'file_paths_only',
  });
  assert.ok(r.ok, r.text);
  assert.match(r.text, /e\.ts/);
});

test('Search accepts top-level globs/pattern aliases', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-norm-'));
  await writeFile(join(dir, 'b.ts'), 'export const avatar = true;\n');
  const r = await callToolRaw(dir, 'Search', {
    globs: ['**/*.ts'], pattern: 'avatar', output_mode: 'file_paths_only',
  });
  assert.ok(r.ok, r.text);
  assert.match(r.text, /b\.ts/);
});

test('Search lifts an inline (?i) flag to case-insensitive matching', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-norm-'));
  await writeFile(join(dir, 'c.md'), '# HALO design\n');
  const r = await callToolRaw(dir, 'Search', {
    file_glob_patterns: ['**/*.md'], content_regex: '(?i)halo', output_mode: 'file_paths_with_match_count',
  });
  assert.ok(r.ok, r.text);
  assert.match(r.text, /c\.md/);
});

test('Search reports a clear error for an invalid content_regex', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-norm-'));
  await writeFile(join(dir, 'd.md'), 'x\n');
  const r = await callToolRaw(dir, 'Search', {
    file_glob_patterns: ['**/*.md'], content_regex: 'range\\\\(',
  });
  assert.equal(r.ok, false);
  assert.match(r.text, /content_regex/);
});

test('Edit coerces a Write-style create call into a file creation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-norm-'));
  const r = await callToolRaw(dir, 'Edit', {
    file_path: 'NOTES.md', contents: '# Notes\nhello\n', mode: 'create',
  });
  assert.ok(r.ok, r.text);
  const written = await readFile(join(dir, 'NOTES.md'), 'utf8');
  assert.equal(written, '# Notes\nhello\n');
});

test('Edit mode:create does NOT overwrite an existing file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trim-norm-'));
  await writeFile(join(dir, 'KEEP.md'), 'original\n');
  const r = await callToolRaw(dir, 'Edit', {
    file_path: 'KEEP.md', contents: 'CLOBBERED\n', mode: 'create',
  });
  assert.ok(r.ok, r.text);
  const after = await readFile(join(dir, 'KEEP.md'), 'utf8');
  assert.equal(after, 'original\n');
});
