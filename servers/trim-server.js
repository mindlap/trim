#!/usr/bin/env node
// Trim MCP server: zero-dep, stdio JSON-RPC 2.0, two fat tools (Search, Edit).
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
  'target', '.gradle', '.idea', '.vscode', 'coverage', '.pnpm', 'vendor',
  'bower_components', '.parcel-cache', '.nuxt', 'out', '.terraform',
  '.svelte-kit', '.expo', '.astro', '.direnv', '.history', '.metals',
  '.bloop', 'tmp', 'logs',
]);

// Kept comfortably below Claude Code's own MCP tool-output-to-file offload
// threshold (~120,000 chars trips it) so Search's own budget message is what
// the model sees, instead of an extra forced file-paging round trip.
const DEFAULT_SEARCH_CHAR_BUDGET = 80000;
const LOCKFILES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml',
  'bun.lockb', 'poetry.lock', 'Pipfile.lock', 'Gemfile.lock', 'Cargo.lock',
  'composer.lock', 'go.sum',
]);

function hasGlobMagic(p) {
  return /[*?{\[]/.test(p);
}

function splitPatternRange(pattern) {
  const hash = pattern.indexOf('#');
  if (hash === -1) return { pathPart: pattern, range: undefined };
  return { pathPart: pattern.slice(0, hash), range: pattern.slice(hash + 1) };
}

function isExplicitlyMentioned(rel, patterns) {
  const base = rel.split('/').pop();
  return patterns.some(p => {
    const { pathPart } = splitPatternRange(String(p));
    if (hasGlobMagic(pathPart)) return pathPart.includes(base);
    const normalized = pathPart.split(sep).join('/');
    return normalized === rel || normalized.endsWith('/' + rel) || normalized.endsWith('/' + base);
  });
}

function isNoisyRel(rel) {
  const base = rel.split('/').pop();
  return LOCKFILES.has(base) || /\.min\.(?:js|css)$/.test(base) || /\.map$/.test(base) || base.startsWith('.pnp.');
}

function looksBinary(text) {
  return text.slice(0, 1024).includes('\0');
}

function looksMinified(text) {
  const lines = text.split('\n').slice(0, 20);
  if (lines.length === 0) return false;
  const avg = lines.reduce((a, l) => a + l.length, 0) / lines.length;
  return avg > 500;
}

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
    const { pathPart, range } = splitPatternRange(String(pat));
    const isAbsolute = pathPart.startsWith('/');
    const spec = pathPart;
    const { base, tail, regex } = compileGlob(spec);
    const walkRoot = isAbsolute
      ? (base || '/')
      : (base ? resolve(cwd, base) : cwd);
    if (!existsSync(walkRoot)) continue;
    const wrStat = statSync(walkRoot);
    if (wrStat.isFile()) {
      // Plain path to a file.
      found.set(walkRoot, { rel: relative(cwd, walkRoot).split(sep).join('/') || walkRoot, mtimeMs: wrStat.mtimeMs, size: wrStat.size, range, explicit: true });
      continue;
    }
    if (tail == null) {
      // Plain path to a directory means "all files under this directory".
      for await (const f of walk(walkRoot, walkRoot)) {
        const rel = relative(cwd, f.abs).split(sep).join('/') || f.abs;
        if (!found.has(f.abs)) found.set(f.abs, { rel, mtimeMs: f.mtimeMs, size: f.size, range, explicit: false });
      }
      continue;
    }
    for await (const f of walk(walkRoot, walkRoot)) {
      if (regex.test(f.rel)) {
        const rel = relative(cwd, f.abs).split(sep).join('/') || f.abs;
        if (!found.has(f.abs)) found.set(f.abs, { rel, mtimeMs: f.mtimeMs, size: f.size, range, explicit: false });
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

function lineOffsets(lines) {
  const offsets = [];
  let pos = 0;
  for (const line of lines) {
    offsets.push(pos);
    pos += line.length + 1;
  }
  return offsets;
}

function lineIndexForOffset(offsets, offset) {
  let lo = 0, hi = offsets.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid] <= offset) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

function findHitLines(text, lines, from, to, regex, multiline) {
  const startLine = Math.max(0, from - 1);
  const endLine = Math.min(lines.length - 1, to - 1);
  if (endLine < startLine) return [];

  if (!multiline) {
    const hits = [];
    for (let i = startLine; i <= endLine; i++) {
      regex.lastIndex = 0;
      if (regex.test(lines[i])) hits.push(i);
    }
    return hits;
  }

  const offsets = lineOffsets(lines);
  const sliceStart = offsets[startLine] ?? 0;
  const afterEnd = endLine + 1 < offsets.length ? offsets[endLine + 1] : text.length;
  const slice = text.slice(sliceStart, afterEnd);
  const hitSet = new Set();
  regex.lastIndex = 0;
  let m;
  while ((m = regex.exec(slice))) {
    const absStart = sliceStart + m.index;
    const absEnd = absStart + Math.max(0, m[0].length - 1);
    const a = lineIndexForOffset(offsets, absStart);
    const b = lineIndexForOffset(offsets, absEnd);
    for (let i = a; i <= b; i++) hitSet.add(i);
    if (m[0].length === 0) regex.lastIndex++;
  }
  return [...hitSet].sort((a, b) => a - b);
}

function buildOutline(rel, text, maxLineLength) {
  const ext = extname(rel);
  const lines = text.split('\n');
  const patterns = ext === '.py'
    ? [/^\s*(?:from\s+\S+\s+import|import\s+\S+)/, /^\s*(?:async\s+)?def\s+\w+/, /^\s*class\s+\w+/]
    : [
        /^import\s+.+/,
        /^export\s+.+/,
        /^(?:export\s+)?(?:async\s+)?function\s+\w+/,
        /^(?:export\s+)?class\s+\w+/,
        /^(?:export\s+)?(?:const|let|var)\s+\w+\s*=/,
        /^(?:export\s+)?(?:interface|type)\s+\w+/,
      ];
  const picked = [];
  for (let i = 0; i < lines.length && picked.length < 40; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line) continue;
    if (patterns.some(re => re.test(ext === '.py' ? line : raw))) {
      picked.push(`${i + 1}:${normalizeLine(line, maxLineLength)}`);
    }
  }
  if (picked.length) return picked.join('\n');
  const first = lines.findIndex(l => l.trim());
  return first >= 0 ? `${first + 1}:${normalizeLine(lines[first].trim(), maxLineLength)}` : '(empty)';
}

function makeOutputBudgeter(out, budget) {
  let used = out.join('\n\n').length;
  let stopped = false;
  return {
    push(block) {
      if (stopped) return false;
      if (!Number.isFinite(budget) || budget <= 0) {
        out.push(block);
        return true;
      }
      const sepLen = out.length ? 2 : 0;
      if (used + sepLen + block.length <= budget) {
        out.push(block);
        used += sepLen + block.length;
        return true;
      }
      const hint = '\n… [Search output budget reached. Narrow file_glob_patterns, add content_regex, use output_mode:"outline", or raise response_char_budget.]';
      const remaining = budget - used - sepLen - hint.length;
      if (remaining > 200) out.push(block.slice(0, remaining) + hint);
      else out.push('Search output budget reached. Narrow file_glob_patterns, add content_regex, use output_mode:"outline", or raise response_char_budget.');
      stopped = true;
      return false;
    },
    get stopped() { return stopped; },
  };
}

// Map common mistaken arg shapes onto the canonical flat schema.
// Only ever fills in fields that are absent, so valid calls are untouched.
function coerceSearchAliases(o) {
  if (!o || typeof o !== 'object') return o;
  const a = { ...o };
  if (a.file_glob_patterns == null) {
    const g = a.globs ?? a.glob ?? a.paths ?? a.file_globs;
    if (g != null) a.file_glob_patterns = Array.isArray(g) ? g : [g];
  }
  if (a.content_regex == null) {
    const r = a.pattern ?? a.regex ?? a.content_pattern ?? a.query;
    if (r != null) a.content_regex = r;
  }
  if (a.output_mode == null) {
    const m = a.mode ?? a.display ?? a.type_output;
    if (m != null) a.output_mode = m;
  }
  if (typeof a.flags === 'string') {
    if (a.flags.includes('i')) a.ignore_case = true;
    if (a.flags.includes('s') || a.flags.includes('m')) a.multiline = true;
  }
  return a;
}

function normalizeSearchArgs(args) {
  let a = { ...(args || {}) };
  // Unwrap a mistaken Grep/Glob-style `queries` wrapper (array or JSON string).
  if (a.file_glob_patterns == null && a.queries != null) {
    let q = a.queries;
    if (typeof q === 'string') { try { q = JSON.parse(q); } catch (_) {} }
    if (Array.isArray(q) && q.length >= 1 && q.every(item => item && typeof item === 'object')) {
      const { queries, ...rest } = a;
      const items = q.map(coerceSearchAliases);
      if (items.length === 1) {
        a = { ...items[0], ...rest };
      } else {
        // Multiple query objects: merge file_glob_patterns across all of them
        // into a single flat query (deduped). This is the more common mistaken
        // shape than the single-item case — models batch several glob-only
        // queries the way they would with Grep/Glob. Only auto-merge when the
        // items agree on every other field (or leave it unset): silently
        // keeping just the first item's content_regex/output_mode would drop
        // a later item's filter without any signal, turning a batch of
        // distinct per-glob searches into an incomplete, misleading result.
        const merged = {};
        const globs = items.flatMap(it => {
          const g = it.file_glob_patterns;
          if (g == null) return [];
          return Array.isArray(g) ? g : [g];
        });
        if (globs.length) merged.file_glob_patterns = [...new Set(globs)];
        const globAliasKeys = new Set(['file_glob_patterns', 'globs', 'glob', 'paths', 'file_globs']);
        let conflictKey = null;
        for (const it of items) {
          for (const [k, v] of Object.entries(it)) {
            if (globAliasKeys.has(k) || v == null) continue;
            if (merged[k] == null) merged[k] = v;
            else if (merged[k] !== v) { conflictKey = k; break; }
          }
          if (conflictKey) break;
        }
        if (conflictKey) {
          throw new Error(
            `Search received multiple query objects with different values for "${conflictKey}" ` +
            '(e.g. a distinct content_regex or output_mode per glob). Merging them would silently ' +
            'drop one query\'s filter and return incomplete results — issue a separate Search call ' +
            'per distinct query instead.'
          );
        }
        a = { ...merged, ...rest };
      }
    }
  }
  a = coerceSearchAliases(a);
  // JS RegExp rejects inline flags like (?i); lift them to ignore_case/multiline.
  if (typeof a.content_regex === 'string') {
    const m = a.content_regex.match(/^\(\?([ims]+)\)/);
    if (m) {
      if (m[1].includes('i')) a.ignore_case = true;
      if (m[1].includes('s') || m[1].includes('m')) a.multiline = true;
      a.content_regex = a.content_regex.slice(m[0].length);
    }
  }
  // A content search with no globs becomes a whole-tree search (budget guard truncates).
  if ((!Array.isArray(a.file_glob_patterns) || a.file_glob_patterns.length === 0) &&
      typeof a.content_regex === 'string' && a.content_regex.length > 0) {
    a.file_glob_patterns = ['**/*'];
  }
  return a;
}

async function searchTool(args, cwd) {
  args = normalizeSearchArgs(args);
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
    response_char_budget = DEFAULT_SEARCH_CHAR_BUDGET,
  } = args;

  if (!Array.isArray(file_glob_patterns) || file_glob_patterns.length === 0) {
    throw new Error(
      'file_glob_patterns is required and must be a non-empty array. ' +
      'Search takes a single flat object — not a Grep/Glob-style `queries` array. ' +
      'Example: { file_glob_patterns: ["client/**/*.ts"], content_regex: "foo", output_mode: "file_paths_only" }. ' +
      'Aliases glob/globs/paths and pattern/regex are accepted; issue separate Search calls instead of multiple queries.'
    );
  }
  const effCwd = searchPath ? resolve(cwd, searchPath) : cwd;
  const sinceMs = if_modified_since ? Date.parse(if_modified_since) : null;

  const files = await resolveGlobs(effCwd, file_glob_patterns);
  let entries = [...files.entries()].map(([abs, meta]) => ({ abs, ...meta }));
  if (type) {
    const ext = type.startsWith('.') ? type : `.${type}`;
    entries = entries.filter(e => extname(e.rel) === ext);
  }
  entries = entries.filter(e => e.explicit || !isNoisyRel(e.rel) || isExplicitlyMentioned(e.rel, file_glob_patterns));
  entries.sort((a, b) => a.rel.localeCompare(b.rel));

  let regex = null;
  if (content_regex) {
    try {
      regex = new RegExp(content_regex, (ignore_case ? 'i' : '') + (multiline ? 's' : '') + 'g');
    } catch (e) {
      throw new Error(
        `Invalid content_regex ${JSON.stringify(content_regex)}: ${e.message}. ` +
        'Use ignore_case:true instead of an inline (?i) flag, and single-escape backslashes ' +
        '(write \\( not \\\\( — JSON over-escaping is a common cause of "Unterminated group").'
      );
    }
  }
  if (file_limit && !regex) entries = entries.slice(0, file_limit);

  const now = new Date().toISOString();
  const out = [];
  out.push(`Results as of ${now}. Pass this value as if_modified_since on next search to skip unchanged files.`);
  const budget = makeOutputBudgeter(out, response_char_budget === 0 ? Infinity : response_char_budget);

  if (output_mode === 'file_paths_only') {
    for (const e of entries) {
      if (!budget.push(e.rel)) break;
    }
    return out.join('\n');
  }

  if (output_mode === 'file_paths_with_match_count') {
    let counted = 0;
    for (const e of entries) {
      if (!regex) {
        if (!budget.push(`${e.rel}\t(no content_regex)`)) break;
        continue;
      }
      try {
        const txt = await readFile(e.abs, 'utf8');
        if (looksBinary(txt) || (!e.explicit && looksMinified(txt))) continue;
        const matches = txt.match(regex);
        if (!budget.push(`${e.rel}\t${matches ? matches.length : 0} matches`)) break;
      } catch {
        if (!budget.push(`${e.rel}\t(read error)`)) break;
      }
      if (file_limit && ++counted >= file_limit) break;
    }
    return out.join('\n');
  }

  if (summary) {
    let emitted = 0;
    for (const e of entries) {
      const mtimeIso = new Date(e.mtimeMs).toISOString();
      if (!regex) {
        if (!budget.push(`${e.rel} ${formatSize(e.size)} ${mtimeIso}`)) break;
        continue;
      }
      try {
        const txt = await readFile(e.abs, 'utf8');
        if (looksBinary(txt) || (!e.explicit && looksMinified(txt))) continue;
        const matches = txt.match(regex);
        if (!matches) continue;
        if (!budget.push(`${e.rel} ${matches.length} matches ${formatSize(e.size)} ${mtimeIso}`)) break;
      } catch {
        if (!budget.push(`${e.rel} (read error)`)) break;
      }
      if (file_limit && ++emitted >= file_limit) break;
    }
    return out.join('\n');
  }

  // file_paths_with_content / outline
  const perFileLimit = lines_per_file === 0 ? Infinity : (lines_per_file ?? 500);
  let unchanged = 0;
  let skipped = 0;
  let emitted = 0;
  for (const e of entries) {
    // Cache short-circuit.
    if (sinceMs && e.mtimeMs <= sinceMs) {
      unchanged++;
      continue;
    }
    let text;
    try { text = await readFile(e.abs, 'utf8'); }
    catch (err) {
      if (!budget.push(`${e.rel}\n(read error: ${err.message})`)) break;
      continue;
    }
    if (looksBinary(text) || (!e.explicit && looksMinified(text))) {
      skipped++;
      continue;
    }
    const lines = text.split('\n');
    const mtimeIso = new Date(e.mtimeMs).toISOString();
    const header = `${e.rel}\n${formatSize(e.size)}\n${mtimeIso}\n---`;

    // Apply #line-range suffix on pattern (if it reached us via entries).
    let from = 1, to = lines.length;
    if (e.range) {
      const m = e.range.match(/^(\d+)(?:-(\d+))?$/);
      if (m) { from = +m[1]; to = m[2] ? +m[2] : lines.length; }
    }

    if (output_mode === 'outline' && !regex) {
      if (!budget.push(`${header}\n${buildOutline(e.rel, text, max_line_length)}`)) break;
      emitted++;
      continue;
    }

    if (!regex) {
      // Read mode. Emit lines [from, to] capped by perFileLimit.
      const slice = lines.slice(from - 1, to);
      const capped = slice.slice(0, perFileLimit);
      const body = capped.map(l => normalizeLine(l, max_line_length)).join('\n');
      if (!budget.push(`${header}\n${body}${slice.length > capped.length ? `\n… [${slice.length - capped.length} more lines]` : ''}`)) break;
      emitted++;
      continue;
    }

    // Grep mode. Find matching line indices then emit with lines_before/after.
    const hits = findHitLines(text, lines, from, to, regex, multiline);
    if (hits.length === 0) continue;
    const show = new Set();
    for (const h of hits) {
      for (let k = Math.max(0, h - lines_before); k <= Math.min(lines.length - 1, h + lines_after); k++) show.add(k);
    }
    const shown = [...show].sort((a, b) => a - b).slice(0, perFileLimit);
    const body = shown.map(i => `${i + 1}:${normalizeLine(lines[i], max_line_length)}`).join('\n');
    if (!budget.push(`${header}\n${body}${hits.length > shown.length ? `\n… [${hits.length - shown.length} more matches]` : ''}`)) break;
    emitted++;
    if (file_limit && emitted >= file_limit) break;
  }
  if (unchanged) out.push(`${unchanged} files unchanged since ${if_modified_since}.`);
  if (skipped) out.push(`${skipped} noisy/binary/minified files skipped. Use exact paths to read them.`);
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

function lineRangeToOffsets(content, range) {
  const m = range?.match(/^(\d+)(?:-(\d+))?$/);
  if (!m) return null;
  const from = Math.max(1, +m[1]);
  const to = m[2] ? Math.max(from, +m[2]) : Infinity;
  const lines = content.split('\n');
  if (from > lines.length) return null;
  const offsets = lineOffsets(lines);
  const start = offsets[from - 1];
  const end = Number.isFinite(to) && to < lines.length ? offsets[to] : content.length;
  return { start, end };
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = Array.from({ length: n + 1 }, (_, i) => i);
  const curr = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev.splice(0, prev.length, ...curr);
  }
  return prev[n];
}

function nearestLines(content, needle) {
  const target = normalizeTypography(String(needle))
    .split('\n')
    .map(s => s.trim())
    .find(Boolean);
  if (!target) return [];
  const targetShort = target.slice(0, 160);
  const scored = content.split('\n').map((line, i) => {
    const sample = normalizeTypography(line.trim()).slice(0, 160);
    const dist = levenshtein(sample, targetShort);
    return { line: i + 1, text: line.trim(), dist };
  }).filter(x => x.text);
  return scored.sort((a, b) => a.dist - b.dist).slice(0, 3);
}

async function editTool(args, cwd) {
  let edits = args.edits;
  // Coerce a Write-style create call (file_path + contents/mode) into a single edit.
  if ((!Array.isArray(edits) || edits.length === 0) && args.file_path != null &&
      (args.contents != null || args.content != null || args.new_string != null)) {
    edits = [{
      file_path: args.file_path,
      new_string: args.contents ?? args.content ?? args.new_string,
      // `create` must NOT overwrite: the create path skips existing files safely.
      overwrite: args.overwrite === true || args.mode === 'overwrite',
    }];
  }
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new Error(
      'edits must be a non-empty array. Edit expects edits:[{file_path, old_string, new_string}]. ' +
      'To create a file, use a single edit with new_string and no old_string.'
    );
  }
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
    let changed = false;
    try { content = await readFile(abs, 'utf8'); }
    catch (err) {
      if (err.code !== 'ENOENT') { results.push(`${abs} (read error: ${err.message})`); continue; }
      isNew = true;
    }

    for (const ed of fileEdits) {
      const { old_string, new_string, overwrite } = ed;
      if (old_string === undefined || old_string === null) {
        if (ed.range && !isNew && !overwrite) {
          const offsets = lineRangeToOffsets(content, ed.range);
          if (!offsets) {
            results.push(`${ed.file_path}: invalid line range — no change`);
            continue;
          }
          const next = content.slice(0, offsets.start) + String(new_string ?? '') + content.slice(offsets.end);
          if (next === content) {
            results.push(`${ed.file_path}: range replacement identical — no change`);
            continue;
          }
          content = next;
          changed = true;
          results.push(`${ed.file_path} (range replaced)`);
          continue;
        }
        // Create or overwrite.
        if (!isNew && !overwrite) {
          results.push(`${ed.file_path}: file exists and overwrite not set — skipped`);
          continue;
        }
        const next = String(new_string ?? '');
        if (next === content && !isNew) {
          results.push(`${ed.file_path}: content identical — no change`);
          continue;
        }
        content = next;
        isNew = false;
        changed = true;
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
        const near = nearestLines(slice, old_string)
          .map(x => `${x.line}: ${normalizeLine(x.text, 160)}`)
          .join('\n');
        results.push(`${ed.file_path}: old_string not found — no change${near ? `\nnearest lines:\n${near}` : ''}`);
        continue;
      }
      const absIdx = searchStart + found.idx;
      const replacement = String(new_string ?? '');
      const next = content.slice(0, absIdx) + replacement + content.slice(absIdx + found.len);
      if (next === content) {
        results.push(`${ed.file_path}: replacement identical — no change`);
        continue;
      }
      content = next;
      changed = true;
      results.push(`${ed.file_path} (1 edit applied)`);
    }

    if (!changed) continue;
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
    file_glob_patterns: { type: 'array', items: { type: 'string' }, description: 'Paths/globs; supports #line-range suffix.' },
    content_regex: { type: 'string', description: 'Regex to match file contents.' },
    output_mode: { type: 'string', enum: ['file_paths_with_content', 'file_paths_only', 'file_paths_with_match_count', 'outline'], description: 'Result shape.' },
    file_limit: { type: 'integer', minimum: 1, description: 'Limit to first N matching files.' },
    lines_per_file: { type: 'integer', minimum: 0, description: 'Max lines per file; 0 = unlimited.' },
    lines_before: { type: 'integer', minimum: 0 },
    lines_after: { type: 'integer', minimum: 0 },
    max_line_length: { type: 'integer', minimum: 0, description: 'Max chars per line; 0 = unlimited.' },
    multiline: { type: 'boolean' },
    ignore_case: { type: 'boolean' },
    summary: { type: 'boolean', description: 'Emit compact one-line-per-file output with size and mtime; content searches include match counts.' },
    type: { type: 'string', description: 'File extension filter, e.g. "ts", "py".' },
    path: { type: 'string', description: 'Search directory. Defaults to cwd.' },
    if_modified_since: { type: 'string', description: 'ISO timestamp; unchanged files are summarized.' },
    response_char_budget: { type: 'integer', minimum: 0, description: 'Max output chars; 0 = unlimited.' },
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
          file_path: { type: 'string', description: 'Path; append #line-range to scope or replace lines.' },
          old_string: { type: 'string', description: 'Text to replace; omit to create or range-replace.' },
          new_string: { type: 'string', description: 'Replacement text.' },
          overwrite: { type: 'boolean', description: 'Allow full-file overwrite/create on existing file.' },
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
    description: 'Batch glob, grep, read, and outline files. Prefer precise paths; use outline for broad maps.',
    inputSchema: SEARCH_SCHEMA,
  },
  {
    name: 'Edit',
    description: 'Batch fuzzy replacements, range replacements, creates, and overwrites across files.',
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
