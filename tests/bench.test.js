import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';

import { filterSuitePrompts, parseArgs } from '../bench/run.js';

async function webappPrompts() {
  const suite = JSON.parse(await readFile(resolve('bench/suite-webapp.json'), 'utf8'));
  return suite.prompts;
}

test('parseArgs parses comma-separated task ids', () => {
  const args = parseArgs([
    'node',
    'bench/run.js',
    '--target',
    '/tmp/target',
    '--config',
    'bench/suite-webapp.json',
    '--task',
    'be-missing-item-404,fe-itemlist-count',
  ]);

  assert.deepEqual([...args.tasks], ['be-missing-item-404', 'fe-itemlist-count']);
});

test('filterSuitePrompts selects one task by id', async () => {
  const prompts = await webappPrompts();
  const filtered = filterSuitePrompts(prompts, new Set(['be-missing-item-404']));

  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'be-missing-item-404');
});

test('filterSuitePrompts selects multiple tasks in suite order', async () => {
  const prompts = await webappPrompts();
  const filtered = filterSuitePrompts(prompts, new Set(['fe-itemlist-count', 'be-missing-item-404']));

  assert.deepEqual(filtered.map(task => task.id), ['be-missing-item-404', 'fe-itemlist-count']);
});

test('filterSuitePrompts reports unknown task ids with valid ids', async () => {
  const prompts = await webappPrompts();

  assert.throws(
    () => filterSuitePrompts(prompts, new Set(['missing-task'])),
    /Unknown task id: missing-task\. Valid task ids: be-missing-item-404, be-delete-item, be-rename-service, fe-itemlist-count, fe-delete-button, fe-item-done-field/
  );
});

test('bench runner help documents task filtering', async () => {
  const child = spawn(process.execPath, ['bench/run.js', '--help'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });

  const code = await new Promise((resolveExit, reject) => {
    child.on('error', reject);
    child.on('close', resolveExit);
  });

  assert.equal(code, 0, stderr);
  assert.match(stdout, /--task <id\[,id\.\.\.\]>/);
});
