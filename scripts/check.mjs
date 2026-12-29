// Repository lint: local markdown links and journey IDs.
// `--staged` reads only the Git index; otherwise tracked and untracked nonignored files.
import { checkLicenses } from './licenses.mjs';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--staged')) {
  console.error('usage: node scripts/check.mjs [--staged]');
  process.exit(2);
}
const staged = args[0] === '--staged';

let root = process.cwd();
const git = (...argv) =>
  execFileSync('git', argv, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
root = git('rev-parse', '--show-toplevel').replace(/\n$/, '');
const list = (...argv) => git(...argv, '-z').split('\0').filter(Boolean);

const errors = [];
const files = new Map(); // repo path -> function returning its text, or null if not a regular file

if (staged) {
  for (const entry of list('ls-files', '--stage')) {
    const [meta, path] = entry.split(/\t(.*)/s);
    const [mode, sha, stage] = meta.split(' ');
    if (stage !== '0') errors.push(`${path}: unmerged index entry`);
    files.set(path, mode.startsWith('100') ? () => git('cat-file', 'blob', sha) : null);
  }
} else {
  for (const path of list('ls-files', '--cached', '--others', '--exclude-standard')) {
    const full = join(root, path);
    const stat = lstatSync(full, { throwIfNoEntry: false });
    if (stat) files.set(path, stat.isFile() ? () => readFileSync(full, 'utf8') : null);
  }
}

const guides = new Set([...files.keys()].filter(path => /^docs\/.*\.md$/i.test(path)));
const targets = new Set(['.', ...files.keys()]);
for (const path of files.keys()) {
  for (let dir = posix.dirname(path); dir !== '.'; dir = posix.dirname(dir)) targets.add(dir);
}

// Blank out fenced blocks and inline code, where link syntax is only an example.
const prose = (text) =>
  text
    .replace(/^ {0,3}(`{3,}|~{3,}).*?(^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gms, '')
    .replace(/(`+)(?:(?!\n\s*\n)[\s\S])*?\1/g, '');

// Inline links and images `](target)`, and reference definitions `[id]: target`.
const link = /\]\(\s*(<[^>\n]*>|(?:[^()\s]|\([^()\s]*\))+)|^ {0,3}\[[^\]\n]+\]:\s*(<[^>\n]*>|\S+)/gm;

for (const [path, read] of files) {
  if (!read || !/\.md$/i.test(path)) continue;
  for (const match of prose(read()).matchAll(link)) {
    const raw = (match[1] ?? match[2]).replace(/^<|>$/g, '');
    if (/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(raw)) continue;
    let target = raw.split(/[?#]/)[0];
    try {
      target = decodeURIComponent(target);
    } catch {
      // Keep a literal `%` as written.
    }
    if (!target) continue;
    const base = target.startsWith('/') ? '.' : posix.dirname(path);
    const resolved = posix.join(base, target).replace(/\/$/, '');
    if (path === 'README.md') guides.delete(resolved);
    if (!targets.has(resolved)) errors.push(`${path}: missing link target ${raw}`);
  }
}

for (const path of guides) errors.push(`${path}: consolidate into an existing guide or link from README.md`);

const readRequired = (path) => {
  const read = files.get(path);
  if (!read) errors.push(`${path}: required file is missing`);
  return read?.() ?? '';
};

checkLicenses(readRequired, errors)

const ids = [...prose(readRequired('docs/testing.md')).matchAll(/^\|\s*(J\d+)\s*\|/gm)].map((m) => m[1]);
for (let n = 1; n <= 8; n++) {
  const id = `J0${n}`;
  if (!ids.includes(id)) errors.push(`docs/testing.md: missing table entry ${id}`);
}
for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) {
  errors.push(`docs/testing.md: duplicate table entry ${id}`);
}
for (const id of new Set(prose(readRequired('docs/board.md')).match(/\bJ\d+\b/g))) {
  if (!ids.includes(id)) errors.push(`docs/board.md: unknown journey ${id}`);
}

for (const error of errors) console.error(error);
if (errors.length) process.exit(1);
console.log(`check: ok (${staged ? 'index' : 'worktree'})`);
