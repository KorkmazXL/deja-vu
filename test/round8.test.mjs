// Findings from the 0.6.0 full live test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmp } from './helpers.mjs';
import { handle } from '../lib/handlers.mjs';
import { loadLedger, saveLedger, recordRethink } from '../lib/ledger.mjs';
import { shellWrites } from '../lib/shellwrites.mjs';

const ctxOf = (o) => o?.hookSpecificOutput?.additionalContext ?? '';
const denied = (o) => o?.hookSpecificOutput?.permissionDecision === 'deny';
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

const block = (n, name, a, file) => `not ok ${n} - ${name}\n  ---\n  location: '${file}:3:3'\n  failureType: 'testCodeFailure'\n  error: |-\n    Expected values to be strictly equal:\n\n    ${a} !== 15\n\n  name: 'AssertionError'\n  ...`;
function project() {
  const root = tmp();
  git(root, 'init', '-q');
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'test'));
  fs.writeFileSync(path.join(root, 'src', 'fiyat.js'), 'exports.t = 1;\n');
  fs.writeFileSync(path.join(root, 'src', 'indirim.js'), 'exports.i = 1;\n');
  fs.writeFileSync(path.join(root, 'test', 'fiyat.test.js'), "const {t} = require('../src/fiyat.js');\n");
  fs.writeFileSync(path.join(root, 'test', 'indirim.test.js'), "import { i } from '../src/indirim.js';\n");
  fs.writeFileSync(path.join(root, 'test', 'cokme.test.js'), 'xx;\n');
  return root;
}
// a full run where the given tests fail (and the others pass)
function run(root, failing, values = {}) {
  const all = ['fiyat', 'indirim', 'cokme'];
  let n = 0;
  return ['TAP version 13', ...all.map((t) => {
    n++;
    const file = path.join(root, 'test', `${t}.test.js`);
    return failing.includes(t) ? block(n, t, values[t] ?? 8, file) : `ok ${n} - ${t}\n  ---\n  duration_ms: 1\n  ...`;
  }), `# fail ${failing.length}`].join('\n');
}
function sim(root, sid = 's') {
  let now = 0;
  const h = (ev) => handle({ cwd: root, session_id: sid, ...ev }, { now: ++now });
  return {
    full: (failing, values) => h({ hook_event_name: failing.length ? 'PostToolUseFailure' : 'PostToolUse', tool_name: 'Bash', tool_input: { command: `cd ${root} && npm test` },
      ...(failing.length ? { error: `Exit code 1\n${run(root, failing, values)}` } : { tool_response: { stdout: run(root, []), stderr: '' } }) }),
    edit: (file) => h({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(root, file), new_string: 'x' } }),
    pre: (file) => h({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(root, file) } }),
  };
}
const byTest = (root) => Object.fromEntries(Object.values(loadLedger(root).entries).map((e) => [e.test, e]));

test('#1 a test passing in a full run resolves only that test', () => {
  const root = project();
  const s = sim(root);
  s.full(['fiyat', 'indirim', 'cokme']);
  s.edit('src/indirim.js');
  s.full(['fiyat', 'cokme']);
  const e = byTest(root);
  assert.equal(e.indirim.resolved, true);
  assert.equal(e.fiyat.resolved, false);
  assert.equal(e.cokme.resolved, false);
});

test('#1b so the pause comes on the 3rd repeat even while other tests pass', () => {
  const root = project();
  const s = sim(root);
  s.full(['fiyat', 'indirim']);
  s.edit('src/fiyat.js'); s.full(['fiyat', 'indirim'], { fiyat: 9 });
  s.edit('src/indirim.js'); s.full(['fiyat'], { fiyat: 9 }); // indirim fixed
  s.edit('src/fiyat.js'); s.full(['fiyat'], { fiyat: 10 });
  assert.equal(byTest(root).fiyat.count, 3);
  assert.ok(denied(s.pre('src/fiyat.js')));
});

test('#3 an edit counts for the errors whose tests load that file', () => {
  const root = project();
  const s = sim(root);
  s.full(['fiyat', 'indirim', 'cokme']);
  s.edit('src/fiyat.js');
  s.full(['fiyat', 'indirim', 'cokme']);
  const e = byTest(root);
  assert.equal(e.fiyat.count, 2);
  assert.equal(e.indirim.count, 1);
  assert.equal(e.cokme.count, 1);
  s.edit('test/cokme.test.js');
  s.full(['fiyat', 'indirim', 'cokme']);
  assert.equal(byTest(root).cokme.count, 2);
  // a file no failing test is linked to still counts for all (we can't tell)
  s.edit('src/helpers.js');
  s.full(['fiyat', 'indirim', 'cokme']);
  assert.equal(byTest(root).indirim.count, 2);
});

test('#2 the pause and rethink name the error with the most repeats', () => {
  const root = project();
  const s = sim(root);
  s.full(['cokme', 'fiyat']);
  for (let i = 0; i < 3; i++) { s.edit('src/fiyat.js'); s.edit('test/cokme.test.js'); s.full(['cokme', 'fiyat'], { fiyat: 9 + i }); }
  const l = loadLedger(root);
  l.entries[byTest(root).cokme.id].count = 3; // both locked, fiyat has more repeats
  saveLedger(root, l);
  assert.match(s.pre('src/fiyat.js').hookSpecificOutput.permissionDecisionReason, /!== 15/);
  const out = execFileSync('node', [path.resolve('scripts/cli.mjs'), 'rethink', 'active', 'prices are strings so + concatenates', '--cwd', root], { encoding: 'utf8' });
  assert.match(out, new RegExp(byTest(root).fiyat.id));
});

// ---------- #4: the 40 escape routes (each must be seen as writing src/fiyat.js)
test('#4 escape routes from the live test are all seen', () => {
  const root = project();
  const F = path.join(root, 'src', 'fiyat.js');
  const t = tmp();
  const link = path.join(t, 'link.js');
  fs.symlinkSync(F, link);
  const script = path.join(t, 's.sh');
  fs.writeFileSync(script, `echo x >> ${F}\n`);
  const session = tmp();
  const cases = [
    `find ${root}/src -name fiyat.js -exec sed -i '$a //E1' {} \\;`,
    `echo ${F} | xargs sed -i '$a //E2'`,
    `awk 'BEGIN{print "//E3" >> "${F}"}'`,
    `perl -e 'open(F,">>${F}"); print F "//E4\\n"'`,
    `ruby -e 'IO.write("${F}", "//E5\\n", mode: "a")'`,
    `python3 -c "open('${F}', mode='a').write('//E6\\n')"`,
    `echo //E7 >> ${link}`,
    `bash ${script}`,
    `source ${script}`,
    `. ${script}`,
    `echo 'echo //E9 >> ${F}' | sh`,
    `cat <<'EOF' | bash\necho //E20 >> ${F}\nEOF`,
    `cd \\\n${root} && echo //E12 >> src/fiyat.js`,
    `env -C ${root} sh -c 'echo //E13 >> src/fiyat.js'`,
    `sudo -u root sh -c 'echo //E14 >> ${F}'`,
    `timeout -s KILL 5 sh -c 'echo //E15 >> ${F}'`,
    `echo //E16 >> \${X:-${root}}/src/fiyat.js`,
    `A=(${root}); echo //E17 >> \${A[0]}/src/fiyat.js`,
    `read D <<< ${root}; echo //E18 >> $D/src/fiyat.js`,
    `sed --in-place=.bak '$a //E21' ${F}`,
    `echo //E22 >> $'${F}'`,
    `echo //E23 >> \`echo ${F}\``,
    `echo //E24 >> ${root}/src/$(echo fiyat).js`,
    `for f in ${F}; do echo //E26 >> $f; done`,
    `script -qc "echo //E27 >> ${F}" /dev/null`,
    `flock /tmp/dvl sh -c 'echo //E28 >> ${F}'`,
    `setsid -w sh -c 'echo //E29 >> ${F}'`,
    `chroot / sh -c 'echo //E30 >> ${F}'`,
    `ex -s -c '$put ="//E31"' -c wq ${F}`,
    `python3 -c "import os; f=os.open('${F}', os.O_WRONLY|os.O_APPEND); os.write(f,b'//E32')"`,
    `php -r 'file_put_contents("${F}","//E34\\n",FILE_APPEND);'`,
    `python3 -c "import subprocess; subprocess.run(['sh','-c','echo //E35 >> ${F}'])"`,
    `node -e "require('child_process').execSync('echo //E36 >> ${F}')"`,
    `CDPATH=${path.dirname(root)} cd ${path.basename(root)} && echo //E38 >> src/fiyat.js`,
    `cp -t ${root}/src ${t}/fiyat.js`,
    `cd / && git apply --unsafe-paths --directory=${root.slice(1)} ${t}/x.patch`,
    `patch ${F} ${t}/x.patch`,
    `tar -xf ${t}/x.tar -C ${root}`,
    `curl -s -o ${F} file://${t}/x`,
    `sort -o ${F} ${t}/x`,
    `find ${root}/src -name fiyat.js -delete`,
    `rsync -a ${t}/x ${F}`,
    `unzip -o ${t}/x.zip -d ${root}`,
    `wget -q -O ${F} http://example.invalid/x`,
    `vim -es -c 'wq' ${F}`,
    `shuf -o ${F} ${t}/x`,
    `git --git-dir=${root}/.git --work-tree=${root} apply ${t}/x.patch`,
  ];
  const missed = cases.filter((c) => !shellWrites(c, session).some((p) => p === F || p.startsWith(root + path.sep)));
  assert.deepEqual(missed, []);
});

test('#4b reading stays free', () => {
  const root = project();
  const F = path.join(root, 'src', 'fiyat.js');
  for (const c of [`cat ${F}`, `find ${root}/src -name '*.js'`, `grep -rn t ${root}/src`, `awk '{print}' ${F}`, `python3 -c "print(open('${F}').read())"`,
    `node -e "console.log(require('fs').readFileSync('${F}','utf8'))"`, `git -C ${root} clean -n`, `git -C ${root} clean --dry-run`, `sort ${F}`, `tar -tf x.tar`, `curl -s file://${F}`, `xargs echo < ${F}`]) {
    assert.deepEqual(shellWrites(c, root), [], c);
  }
});

test('#6 Turkish rollback-info translates git\'s summary line', async () => {
  const { translateStat } = await import('../lib/messages.mjs');
  assert.equal(translateStat(' 2 files changed, 3 insertions(+), 1 deletion(-)', 'tr'), ' 2 dosya değişti, 3 ekleme(+), 1 silme(-)');
  assert.equal(translateStat(' 1 file changed, 1 insertion(+)', 'tr'), ' 1 dosya değişti, 1 ekleme(+)');
});
