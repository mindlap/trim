#!/usr/bin/env node
// Trim MCP server: zero-dep, stdio JSON-RPC 2.0, two fat tools (Search, Edit).
// Mechanism mirrors WozCode's Search/Edit contract so agent prompt-space transfers.
// NO telemetry. NO network. Read stdin, write stdout, log errors to stderr.

import { readFile, writeFile, stat, readdir, mkdir } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { resolve, relative, join, dirname, sep, extname } from 'node:path';

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'trim', version: '0.1.0' };

// ───────────────────────── glob ─────────────────────────
// Minimatch-compatible-ish: supports **, *, ?, {a,b}, character classes [abc].
// Enough for real-world file_glob_patterns. No negation, no extglob.
function globToRegex(glob) {
  let re = '';
  let i = 0;
  const n = glob.length;
  while (i < n) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        // `**/` → any depth; `**` at end → rest of path
        if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 3; continue; }
        re += '.*'; i += 2; continue;
      }
      re += '[^/]*'; i++; continue;
    }
    if (c === '?') { re += '[^/]'; i++; continue; }
    if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end === -1) { re += '\\{'; i++; continue; }
      const parts = glob.slice(i + 1, end).split(',').map(globToRegex);
      re += '(?:' + parts.join('|') + ')';
      i = end + 1; continue;
    }
    if (c === '[') {
      const end = glob.indexOf(']', i);
      if (end === -1) { re += '\\['; i++; continue; }
      re += glob.slice(i, end + 1);
      i = end + 1; continue;
    }
    if ('.+^$()|\\'.includes(c)) { re += '\\' + c; i++; continue; }
    re += c; i++;
  }
  return re;
}

function compileGlob(glob) {
  // Split pattern into dir prefix (no wildcards) + wild tail, for efficient walking.
  const firstWild = glob.search(/[*?{\[]/);
  let base = '';
  let tail = glob;
  if (firstWild > 0) {
    const lastSlash = glob.lastIndexOf('/', firstWild - 1);
    if (lastSlash >= 0) { base = glob.slice(0, lastSlash); tail = glob.slice(lastSlash + 1); }
  } else if (firstWild === -1) {
    // Plain path, no wildcards.
    return { base: glob, tail: null, regex: null };
  }
  const regex = new RegExp('^' + globToRegex(tail) + '$');
  return { base, tail, regex };
}

const DEFAULT_IGNORES = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__', '.next', '.turbo',
  'dist', 'build', '.cache', '.pytest_cache', '.mypy_cache', '.tox',
  'target', '.gradle', '.idea', '.vscode',
]);

async function* walk(root, rootAbs) {
  // Yields { abs, rel, mtimeMs } for each file under rootAbs.
  const entries = await readdir(rootAbs, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (DEFAULT_IGNORES.has(e.name)) continue;
    const abs = join(rootAbs, e.name);
    const rel = root === abs ? e.name : relative(root, abs);
    if (e.isDirectory()) {
      yield* walk(root, abs);
    } else if (e.isFile() || e.isSymbolicLink()) {
      try {
        const st = await stat(abs);
        yield { abs, rel: rel.split(sep).join('/'), mtimeMs: st.mtimeMs, size: st.size };
      } catch {}
    }
  }
}

async function resolveGlobs(cwd, patterns) {
  // Returns Map<absPath, {rel, mtimeMs, size}>. Dedupes across patterns.
  const found = new Map();
  for (const pat of patterns) {
    // Strip #line-range suffix for matching (stored separately).
    const [pathPart, range] = pat.split('#');
    const isAbsolute = pathPart.startsWith('/');
    const spec = isAbsolute ? pathPart : pathPart;
    const { base, tail, regex } = compileGlob(spec);
    const walkRoot = isAbsolute
      ? (base || '/')
      : (base ? resolve(cwd, base) : cwd);
    if (!existsSync(walkRoot)) continue;
    const wrStat = statSync(walkRoot);
    if (wrStat.isFile()) {
      // Plain path to a file.
      found.set(walkRoot, { rel: relative(cwd, walkRoot).split(sep).join('/') || walkRoot, mtimeMs: wrStat.mtimeMs, size: wrStat.size, range });
      continue;
    }
    if (tail == null) continue; // base was a dir with no pattern
    for await (const f of walk(walkRoot, walkRoot)) {
      if (regex.test(f.rel)) {
        const rel = relative(cwd, f.abs).split(sep).join('/') || f.abs;
        if (!found.has(f.abs)) found.set(f.abs, { rel, mtimeMs: f.mtimeMs, size: f.size, range });
      }
    }
  }
  return found;
}

// ─────────────────────── Search tool ───────────────────────
function normalizeLine(line, maxLen) {
  if (!maxLen || maxLen === 0) return line;
  if (line.length <= maxLen) return line;
  return line.slice(0, maxLen) + ` [⋯${maxLen + 1}-${line.length}]`;
}

async function searchTool(args, cwd) {
  const {
    file_glob_patterns,
    content_regex,
    output_mode = 'file_paths_with_content',
    file_limit,
    lines_per_file,
    lines_before = 0,
    lines_after = 0,
    max_line_length = 1000,
    multiline = false,
    ignore_case = false,
    summary = false,
    type,
    path: searchPath,
    if_modified_since,
  } = args;

  if (!Array.isArray(file_glob_patterns) || file_glob_patterns.length === 0) {
    throw new Error('file_glob_patterns is required and must be a non-empty array');
  }
  const effCwd = searchPath ? resolve(cwd, searchPath) : cwd;
  const sinceMs = if_modified_since ? Date.parse(if_modified_since) : null;

  // Narrow by type (extension): if set, require file to match.
  const typeFilter = type ? new RegExp('\\.' + type + '$') : null;

  const files = await resolveGlobs(effCwd, file_glob_patterns);
  let entries = [...files.entries()].map(([abs, meta]) => ({ abs, ...meta }));
  if (typeFilter) entries = entries.filter(e => typeFilter.test(e.rel));
  entries.sort((a, b) => a.rel.localeCompare(b.rel));
  if (file_limit) entries = entries.slice(0, file_limit);

  const regex = content_regex
    ? new RegExp(content_regex, (ignore_case ? 'i' : '') + (multiline ? 's' : '') + 'g')
    : null;

  const now = new Date().toISOString();
  const out = [];
  out.push(`Results as of ${now}. Pass this value as if_modified_since on next search to skip unchanged files.`);

  if (output_mode === 'file_paths_only') {
    for (const e of entries) out.push(e.rel);
    return out.join('\n');
  }

  if (output_mode === 'file_paths_with_match_count') {
    for (const e of entries) {
      if (!regex) { out.push(`${e.rel}\t(no content_regex)`); continue; }
      try {
        const txt = await readFile(e.abs, 'utf8');
        const matches = txt.match(regex);
        out.push(`${e.rel}\t${matches ? matches.length : 0} matches`);
      } catch { out.push(`${e.rel}\t(read error)`); }
    }
    return out.join('\n');
  }

  // file_paths_with_content
  const perFileLimit = lines_per_file === 0 ? Infinity : (lines_per_file ?? 500);
  for (const e of entries) {
    // Cache short-circuit.
    if (sinceMs && e.mtimeMs <= sinceMs) {
      out.push(`${e.rel}\n${formatSize(e.size)}\n${new Date(e.mtimeMs).toISOString()}\n---\n(unchanged)`);
      continue;
    }
    let text;
    try { text = await readFile(e.abs, 'utf8'); }
    catch (err) { out.push(`${e.rel}\n(read error: ${err.message})`); continue; }
    const lines = text.split('\n');
    const mtimeIso = new Date(e.mtimeMs).toISOString();
    const header = `${e.rel}\n${formatSize(e.size)}\n${mtimeIso}\n---`;

    // Apply #line-range suffix on pattern (if it reached us via entries).
    let from = 1, to = lines.length;
    if (e.range) {
      const m = e.range.match(/^(\d+)(?:-(\d+))?$/);
      if (m) { from = +m[1]; to = m[2] ? +m[2] : lines.length; }
    }

    if (!regex) {
      // Read mode. Emit lines [from, to] capped by perFileLimit.
      const slice = lines.slice(from - 1, to);
      const capped = slice.slice(0, perFileLimit);
      const body = capped.map(l => normalizeLine(l, max_line_length)).join('\n');
      out.push(`${header}\n${body}${slice.length > capped.length ? `\n… [${slice.length - capped.length} more lines]` : ''}`);
      continue;
    }

    // Grep mode. Find matching line indices then emit with lines_before/after.
    const hits = [];
    for (let i = from - 1; i < Math.min(to, lines.length); i++) {
      regex.lastIndex = 0;
      if (regex.test(lines[i])) hits.push(i);
    }
    if (hits.length === 0) continue;
    const show = new Set();
    for (const h of hits) {
      for (let k = Math.max(0, h - lines_before); k <= Math.min(lines.length - 1, h + lines_after); k++) show.add(k);
    }
    const shown = [...show].sort((a, b) => a - b).slice(0, perFileLimit);
    const body = shown.map(i => `${i + 1}:${normalizeLine(lines[i], max_line_length)}`).join('\n');
    out.push(`${header}\n${body}${hits.length > shown.length ? `\n… [${hits.length - shown.length} more matches]` : ''}`);
  }
  return out.join('\n\n');
}

function formatSize(n) {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

// ──────────────────────── Edit tool ────────────────────────
function normalizeTypography(s) {
  return s
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...');
}

function findFuzzy(haystack, needle) {
  // Try exact, then whitespace-tolerant, then typography-normalized.
  let idx = haystack.indexOf(needle);
  if (idx >= 0) return { idx, len: needle.length };
  const hN = normalizeTypography(haystack);
  const nN = normalizeTypography(needle);
  idx = hN.indexOf(nN);
  if (idx >= 0) return { idx, len: nN.length };
  // Whitespace-tolerant: collapse runs of whitespace.
  const hW = hN.replace(/[ \t]+/g, ' ');
  const nW = nN.replace(/[ \t]+/g, ' ');
  idx = hW.indexOf(nW);
  if (idx >= 0) {
    // Walk hN to find original position corresponding to compressed idx.
    let compressed = 0, origIdx = 0;
    while (origIdx < hN.length && compressed < idx) {
      if (/[ \t]/.test(hN[origIdx])) {
        while (origIdx < hN.length && /[ \t]/.test(hN[origIdx])) origIdx++;
        compressed++;
      } else { origIdx++; compressed++; }
    }
    // Length: same compressed length, expand back.
    let endCompressed = 0, endOrig = origIdx;
    while (endOrig < hN.length && endCompressed < nW.length) {
      if (/[ \t]/.test(hN[endOrig])) {
        while (endOrig < hN.length && /[ \t]/.test(hN[endOrig])) endOrig++;
        endCompressed++;
      } else { endOrig++; endCompressed++; }
    }
    return { idx: origIdx, len: endOrig - origIdx };
  }
  return null;
}

async function editTool(args, cwd) {
  const edits = args.edits;
  if (!Array.isArray(edits) || edits.length === 0) throw new Error('edits must be a non-empty array');
  const results = [];

  // Group edits per file so in-sequence application works.
  const byFile = new Map();
  for (const ed of edits) {
    const [pathPart, range] = String(ed.file_path).split('#');
    const abs = pathPart.startsWith('/') ? pathPart : resolve(cwd, pathPart);
    if (!byFile.has(abs)) byFile.set(abs, []);
    byFile.get(abs).push({ ...ed, abs, range });
  }

  for (const [abs, fileEdits] of byFile) {
    let content = '';
    let isNew = false;
    try { content = await readFile(abs, 'utf8'); }
    catch (err) {
      if (err.code !== 'ENOENT') { results.push(`${abs} (read error: ${err.message})`); continue; }
      isNew = true;
    }

    for (const ed of fileEdits) {
      const { old_string, new_string, overwrite } = ed;
      if (old_string === undefined || old_string === null) {
        // Create or overwrite.
        if (!isNew && !overwrite) {
          results.push(`${ed.file_path}: file exists and overwrite not set — skipped`);
          continue;
        }
        content = String(new_string ?? '');
        isNew = false;
        results.push(`${ed.file_path} (${overwrite ? 'overwritten' : 'created'}, ${content.split('\n').length} lines)`);
        continue;
      }
      // Apply line-range constraint.
      let searchStart = 0, searchEnd = content.length;
      if (ed.range) {
        const m = ed.range.match(/^(\d+)(?:-(\d+))?$/);
        if (m) {
          const from = +m[1], to = m[2] ? +m[2] : Infinity;
          const lines = content.split('\n');
          let pos = 0;
          for (let i = 0; i < lines.length; i++) {
            if (i + 1 === from) searchStart = pos;
            if (i + 1 === to) { searchEnd = pos + lines[i].length; break; }
            pos += lines[i].length + 1;
          }
        }
      }
      const slice = content.slice(searchStart, searchEnd);
      const found = findFuzzy(slice, String(old_string));
      if (!found) {
        results.push(`${ed.file_path}: old_string not found — no change`);
        continue;
      }
      const absIdx = searchStart + found.idx;
      content = content.slice(0, absIdx) + String(new_string ?? '') + content.slice(absIdx + found.len);
      results.push(`${ed.file_path} (1 edit applied)`);
    }

    try {
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, content, 'utf8');
    } catch (err) {
      results.push(`${abs} (write error: ${err.message})`);
    }
  }
  return results.join('\n');
}

// ──────────────────── MCP protocol (stdio) ────────────────────
const SEARCH_SCHEMA = {
  type: 'object',
  properties: {
    file_glob_patterns: { type: 'array', items: { type: 'string' }, description: 'Array of exact file paths and/or glob patterns relative to cwd (or absolute). Multiple patterns combine with OR. Include all likely candidate paths in one call instead of separate calls per directory or extension. Entries may include #line-range suffix for targeted reads: "src/foo.ts#16" (from line 16) or "src/foo.ts#16-27" (lines 16–27).' },
    content_regex: { type: 'string', description: 'Regex pattern to search inside files. Prefer one combined regex with | (e.g. "foo|bar|baz") instead of separate calls.' },
    output_mode: { type: 'string', enum: ['file_paths_with_content', 'file_paths_only', 'file_paths_with_match_count'], description: 'Result shape. Default to file_paths_with_content whenever contents may be needed — it avoids a roundtrip.' },
    file_limit: { type: 'integer', minimum: 1, description: 'Limit to first N matching files.' },
    lines_per_file: { type: 'integer', minimum: 0, description: 'Max matching lines per file. Omitted = 500. 0 = unlimited.' },
    lines_before: { type: 'integer', minimum: 0 },
    lines_after: { type: 'integer', minimum: 0 },
    max_line_length: { type: 'integer', minimum: 0, description: 'Omitted = 1000. 0 = unlimited.' },
    multiline: { type: 'boolean' },
    ignore_case: { type: 'boolean' },
    summary: { type: 'boolean', description: 'Reserved; currently ignored.' },
    type: { type: 'string', description: 'File extension filter, e.g. "ts", "py".' },
    path: { type: 'string', description: 'Search directory. Defaults to cwd.' },
    if_modified_since: { type: 'string', description: 'ISO timestamp from a previous search. Files unchanged since return (unchanged) with metadata only — no content re-sent. Saves tokens on repeat reads.' },
  },
  required: ['file_glob_patterns'],
};

const EDIT_SCHEMA = {
  type: 'object',
  properties: {
    edits: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Path to the file. Prefer relative paths. Append #line-range (e.g. "src/foo.ts#100-200") to scope match.' },
          old_string: { type: 'string', description: 'Text to find (fuzzy match). Omit to create a new file.' },
          new_string: { type: 'string', description: 'Replacement text (or full content for new files).' },
          overwrite: { type: 'boolean', description: 'When true with old_string omitted, replace entire file content.' },
        },
        required: ['file_path', 'new_string'],
      },
    },
  },
  required: ['edits'],
};

const TOOLS = [
  {
    name: 'Search',
    description:
      'Combined file discovery, grep, and file-reading tool. ONE combined call with many patterns beats a sequence of narrow calls.\n\n' +
      'Defaults:\n' +
      '- Use output_mode "file_paths_with_content" whenever file contents might be needed — it discovers and reads in one step.\n' +
      '- Combine file_glob_patterns with content_regex or type in the same call to narrow by scope and content simultaneously.\n' +
      '- Batch alternatives: multiple globs in file_glob_patterns, or regex alternation with | in content_regex.\n' +
      '- Run independent searches in parallel within a single response — do not chain them serially.\n\n' +
      'Split into multiple calls ONLY when (a) the second call depends on filenames discovered by the first, or (b) several unrelated searches should run in parallel.\n\n' +
      'Pass back "Results as of <ts>" as if_modified_since on re-reads to skip unchanged files — unchanged entries return metadata only, no re-sent content.',
    inputSchema: SEARCH_SCHEMA,
  },
  {
    name: 'Edit',
    description:
      'Search/replace edit files with fuzzy matching, or create new files (omit old_string). The edits[] array is the batching surface — put EVERY change you are making in one call, whether ten edits to one file or one edit each to ten files. One call with ten edits beats ten calls with one edit each.\n\n' +
      'Prefer the smallest edit that satisfies the request — targeted old_string/new_string beats regenerating a whole file. Smart quotes, em-dashes, and ellipsis are normalized during matching. For structural tokens (});, }, )) include 2-3 lines of surrounding context to disambiguate, or add a #line-range suffix on file_path.',
    inputSchema: EDIT_SCHEMA,
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function handle(msg) {
  const { id, method, params } = msg;
  try {
    if (method === 'initialize') {
      return { id, result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: SERVER_INFO } };
    }
    if (method === 'notifications/initialized') return null;
    if (method === 'tools/list') {
      return { id, result: { tools: TOOLS } };
    }
    if (method === 'tools/call') {
      const { name, arguments: args } = params || {};
      const cwd = process.cwd();
      let text;
      if (name === 'Search') text = await searchTool(args || {}, cwd);
      else if (name === 'Edit') text = await editTool(args || {}, cwd);
      else throw new Error(`Unknown tool: ${name}`);
      return { id, result: { content: [{ type: 'text', text: String(text) }] } };
    }
    if (method === 'ping') return { id, result: {} };
    return { id, error: { code: -32601, message: `Method not found: ${method}` } };
  } catch (err) {
    return { id, error: { code: -32000, message: err.message, data: err.stack } };
  }
}

let buf = '';
const pending = new Set();
let stdinEnded = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    const frames = Array.isArray(msg) ? msg : [msg];
    for (const m of frames) {
      const p = (async () => {
        const resp = await handle(m);
        if (resp && m.id !== undefined) send({ jsonrpc: '2.0', ...resp });
      })().catch(err => { process.stderr.write(`trim-server error: ${err.stack || err.message}\n`); })
        .finally(() => { pending.delete(p); maybeExit(); });
      pending.add(p);
    }
  }
});
process.stdin.on('end', () => { stdinEnded = true; maybeExit(); });
function maybeExit() { if (stdinEnded && pending.size === 0) process.exit(0); }
