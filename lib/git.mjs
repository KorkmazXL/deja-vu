// Known-good snapshots kept under refs/dejavu/*. They include untracked (but not
// ignored) files, and never touch branches, the index, HEAD or the stash list.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const IDENTITY_ENV = {
  GIT_AUTHOR_NAME: 'deja-vu', GIT_AUTHOR_EMAIL: 'deja-vu@localhost',
  GIT_COMMITTER_NAME: 'deja-vu', GIT_COMMITTER_EMAIL: 'deja-vu@localhost',
};

function gitRaw(cwd, args, env) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'],
    env: env ? { ...process.env, ...env } : process.env,
  });
}
const git = (cwd, args, env) => gitRaw(cwd, args, env).trim();

function inRepo(cwd) {
  try {
    return git(cwd, ['rev-parse', '--is-inside-work-tree']) === 'true';
  } catch {
    return false;
  }
}

const top = (cwd) => git(cwd, ['rev-parse', '--show-toplevel']);

function headOrNull(cwd) {
  try {
    return git(cwd, ['rev-parse', '--verify', '-q', 'HEAD']);
  } catch {
    return null; // no commits yet
  }
}

// Commit the whole working tree (tracked + untracked, minus ignored) through a
// throwaway index, so the user's real index is never touched.
function snapshot(cwd, refName, message) {
  const tmpIndex = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dejavu-')), 'index');
  try {
    const realIndex = path.resolve(cwd, git(cwd, ['rev-parse', '--git-path', 'index']));
    if (fs.existsSync(realIndex)) fs.copyFileSync(realIndex, tmpIndex); // reuse stat cache: fast
    const env = { ...IDENTITY_ENV, GIT_INDEX_FILE: tmpIndex };
    git(cwd, ['add', '-A', '--', '.'], env);
    const tree = git(cwd, ['write-tree'], env);
    const head = headOrNull(cwd);
    const ref = git(cwd, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', message], env);
    git(cwd, ['update-ref', refName, ref]);
    return ref;
  } finally {
    fs.rmSync(path.dirname(tmpIndex), { recursive: true, force: true });
  }
}

export function snapshotGood(cwd) {
  if (!inRepo(cwd)) return null;
  try {
    return snapshot(top(cwd), 'refs/dejavu/good', 'deja-vu: known-good snapshot');
  } catch {
    return null;
  }
}

export function describeRollback(cwd, ref) {
  if (!ref || !inRepo(cwd)) return null;
  try {
    cwd = top(cwd);
    const now = snapshot(cwd, 'refs/dejavu/preview', 'deja-vu: preview');
    return gitRaw(cwd, ['diff', '--stat', ref, now]).replace(/\s+$/, '') || '(no differences)';
  } catch {
    return null;
  }
}

export function applyRollback(cwd, ref) {
  if (!ref || !inRepo(cwd)) throw new Error('rollback needs a git repository and a known-good point');
  cwd = top(cwd);
  const backup = snapshot(cwd, `refs/dejavu/before-rollback/${Date.now()}`, 'deja-vu: state before rollback');
  // Files that appeared after the known-good point (they are safe in the backup).
  const added = git(cwd, ['diff', '--name-only', '--no-renames', '--diff-filter=A', ref, backup]).split('\n').filter(Boolean);
  for (const f of added) fs.rmSync(path.join(cwd, f), { force: true });
  // Tree paths come from ls-tree, so pass them as literal pathspecs.
  if (git(cwd, ['ls-tree', '-r', '--name-only', ref])) {
    git(cwd, ['restore', `--source=${ref}`, '--worktree', '--', '.']);
  }
  return { backup, restore: `git -C "${cwd}" restore --source=${backup} --worktree -- .` };
}

// The last known-good point kept in git (refs/dejavu/good), with its time.
export function readGood(cwd) {
  if (!inRepo(cwd)) return null;
  try {
    const ref = git(cwd, ['rev-parse', '--verify', '-q', 'refs/dejavu/good']);
    const at = Number(git(cwd, ['log', '-1', '--format=%ct', ref])) * 1000;
    return ref ? { ref, at } : null;
  } catch {
    return null;
  }
}
