// Known-good snapshots kept under refs/dejavu/*, never touching branches or the stash list.
import { execFileSync } from 'node:child_process';

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function inRepo(cwd) {
  try {
    return git(cwd, ['rev-parse', '--is-inside-work-tree']) === 'true';
  } catch {
    return false;
  }
}

function snapshot(cwd, refName, message) {
  let ref = git(cwd, ['stash', 'create', message]);
  if (!ref) ref = git(cwd, ['rev-parse', 'HEAD']); // clean tree
  git(cwd, ['update-ref', refName, ref]);
  return ref;
}

export function snapshotGood(cwd) {
  if (!inRepo(cwd)) return null;
  try {
    return snapshot(cwd, 'refs/dejavu/good', 'deja-vu: known-good snapshot');
  } catch {
    return null; // e.g. repo without any commit yet
  }
}

export function describeRollback(cwd, ref) {
  if (!ref || !inRepo(cwd)) return null;
  try {
    return git(cwd, ['diff', '--stat', ref]) || '(no differences)';
  } catch {
    return null;
  }
}

export function applyRollback(cwd, ref) {
  if (!ref || !inRepo(cwd)) throw new Error('rollback needs a git repository and a known-good point');
  const backup = snapshot(cwd, `refs/dejavu/before-rollback/${Date.now()}`, 'deja-vu: state before rollback');
  git(cwd, ['restore', `--source=${ref}`, '--worktree', '--', '.']);
  return { backup };
}
