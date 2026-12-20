import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeTargets } from '../lib/shellwrites.mjs';

const W = (c) => writeTargets(c, '/proj');

test('redirections and file tools that write project files', () => {
  assert.deepEqual(W('echo "x" > src/a.js'), ['src/a.js']);
  assert.deepEqual(W('printf y >> notes.txt'), ['notes.txt']);
  assert.deepEqual(W("cat > m.js <<'EOF'\nexports.add=(a,b)=>a+b\nEOF"), ['m.js']);
  assert.deepEqual(W('echo x | tee -a src/b.js'), ['src/b.js']);
  assert.deepEqual(W("sed -i 's/-/+/' m.js"), ['m.js']);
  assert.deepEqual(W("perl -pi -e 's/a/b/' m.js"), ['m.js']);
  assert.deepEqual(W('cp /tmp/x.js m.js'), ['m.js']);
  assert.deepEqual(W('mv old.js new.js'), ['old.js', 'new.js']);
  assert.deepEqual(W('rm -f m.js'), ['m.js']);
  assert.deepEqual(W('git checkout -- m.js'), ['(git)']);
  assert.deepEqual(W('git apply fix.patch'), ['(git)']);
  assert.deepEqual(W('patch -p1 < fix.patch'), ['(patch)']);
  assert.deepEqual(W(`python3 -c "open('m.js','w').write('x')"`), ['m.js']);
  assert.deepEqual(W(`node -e "require('fs').writeFileSync('m.js','x')"`), ['m.js']);
  assert.deepEqual(W("python3 - <<'PY'\nopen('m.js','w').write('x')\nPY"), ['m.js']);
  assert.deepEqual(W(`python3 -c "import sys; open(sys.argv[1],'w').write('x')" m.js`), ['(script)']);
  assert.deepEqual(W('echo x > /proj/src/c.js'), ['src/c.js']);
});

test('reads, tests, temp files, /dev/null and Déjà Vu itself are not writes', () => {
  for (const c of [
    'npm test', 'npm test 2>&1', 'npm test > /dev/null 2>&1', 'cat m.js', 'grep -n add m.js',
    'echo x > /tmp/scratch.txt', 'node -e "console.log(1+1)"', `python3 -c "print(open('m.js').read())"`,
    'git status', 'git diff', 'git log --oneline', 'ls > /dev/null',
    'node "/root/.claude/plugins/cache/deja-vu/deja-vu/0.2.2/scripts/cli.mjs" rethink active "x > y"',
    'echo x > /other/place.txt',
  ]) assert.deepEqual(W(c), [], c);
});
