#!/usr/bin/env node
// Generates a benchmark target repo by copying bench/fixtures/<suite>/ to <dest>
// and running `git init && git commit`. The resulting repo is what
// `bench/run.js --target <dest>` resets between runs.
//
// NO telemetry, NO network. Only writes inside <dest>.

import { readdir, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join, dirname, relative } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function parseArgs(argv) {
  const a = { suite: null, dest: null, force: false };
  for (let i = 2; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--suite') a.suite = argv[++i];
    else if (v === '--dest') a.dest = resolve(argv[++i]);
    else if (v === '--force') a.force = true;
    else if (v === '-h' || v === '--help') { help(); process.exit(0); }
    else { console.error(`unknown arg: ${v}`); process.exit(2); }
  }
  if (!a.suite || !['small', 'large', 'webapp'].includes(a.suite)) {
    console.error('Required: --suite small|large|webapp');
    help();
    process.exit(2);
  }
  if (!a.dest) { console.error('Required: --dest <path>'); help(); process.exit(2); }
  return a;
}

function help() {
  process.stdout.write(`Usage: node scripts/make-target.js --suite <small|large|webapp> --dest <path> [--force]

Copies bench/fixtures/<suite>/ to <dest> and git-initializes the result.

  --suite small|large|webapp  Which fixture set to copy.
                         small  matches bench/suite.json        (5 prompts, ~$0.60 sweep)
                         large  matches bench/suite-large.json   (15 prompts, ~$3 sweep)
                         webapp matches bench/suite-webapp.json  (6 graded tasks, React+Python)
  --dest <path>        Destination directory. Must not exist unless --force.
  --force              Remove <dest> before copying.
`);
}

// Directories never copied into the fixture target — installed deps + caches.
const SKIP_DIRS = new Set(['node_modules', '.venv', '__pycache__', '.pytest_cache', 'dist']);

async function walkFiles(root) {
  const out = [];
  async function go(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        await go(abs);
      } else if (e.isFile()) out.push(abs);
    }
  }
  await go(root);
  return out;
}

function run(cmd, args, opts = {}) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], ...opts });
    p.on('close', c => c === 0 ? res() : rej(new Error(`${cmd} ${args.join(' ')} exited ${c}`)));
    p.on('error', rej);
  });
}

async function main() {
  const args = parseArgs(process.argv);
  const src = join(ROOT, 'bench', 'fixtures', args.suite);
  if (!existsSync(src)) {
    console.error(`fixture tree not found: ${src}`);
    process.exit(1);
  }
  if (existsSync(args.dest)) {
    if (!args.force) {
      console.error(`dest exists: ${args.dest}\nPass --force to overwrite.`);
      process.exit(1);
    }
    await rm(args.dest, { recursive: true, force: true });
  }
  await mkdir(args.dest, { recursive: true });

  const files = await walkFiles(src);
  for (const f of files) {
    const rel = relative(src, f);
    const target = join(args.dest, rel);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, await readFile(f));
  }
  process.stdout.write(`Wrote ${files.length} file${files.length === 1 ? '' : 's'} from bench/fixtures/${args.suite}/ → ${args.dest}\n`);

  // git init + initial commit, using inline identity so this works on machines
  // with no global git user config.
  await run('git', ['init', '-q', '-b', 'main'], { cwd: args.dest });
  await run('git', [
    '-c', 'user.email=fixture@trim.local',
    '-c', 'user.name=Trim Fixture',
    '-c', 'commit.gpgsign=false',
    'add', '-A',
  ], { cwd: args.dest });
  await run('git', [
    '-c', 'user.email=fixture@trim.local',
    '-c', 'user.name=Trim Fixture',
    '-c', 'commit.gpgsign=false',
    'commit', '-q', '-m', `fixture: ${args.suite}`,
  ], { cwd: args.dest });
  process.stdout.write(`Initialized git repo at ${args.dest}\n`);
  const cfgName = args.suite === 'small' ? 'suite' : `suite-${args.suite}`;
  process.stdout.write(`Now run: node bench/run.js --target ${args.dest} --config bench/${cfgName}.json --variants baseline,trim\n`);
}

main().catch(err => { console.error(err.message); process.exit(1); });
