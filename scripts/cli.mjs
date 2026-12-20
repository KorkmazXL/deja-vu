#!/usr/bin/env node
// Déjà Vu command line, used by the /deja-vu:* skills and by Claude.
//   status | rethink <id|active> <text> | annotate <id> <n> <why>
//   rollback-info | rollback-apply --yes | mute <id> | forget <id>      [--cwd dir]
import { loadLedger, saveLedger, recordRethink, annotate, mute, unmute, forget } from '../lib/ledger.mjs';
import { describeRollback, applyRollback, readGood } from '../lib/git.mjs';
import { lockingEntry } from '../lib/handlers.mjs';
import { translateStat } from '../lib/messages.mjs';
import { loadConfig } from '../lib/config.mjs';
import { projectRoot } from '../lib/root.mjs';

// `status | head` closes the pipe early: that's fine, not a crash.
process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); throw e; });

const argv = process.argv.slice(2);
let cwd = process.cwd();
const ci = argv.indexOf('--cwd');
if (ci !== -1) { cwd = argv[ci + 1]; argv.splice(ci, 2); }
cwd = projectRoot(cwd);
const yes = argv.includes('--yes');
const [cmd, ...rest] = argv.filter((a) => a !== '--yes');

const M = {
  en: {
    empty: 'No repeated errors recorded yet.', open: 'OPEN', resolved: 'resolved', muted: 'muted',
    st_failed: 'failed', st_passed: 'passed', st_open: 'open', pseudo_git: 'git command', pseudo_script: 'script', pseudo_patch: 'patch',
    hyp: 'hypothesis', good: 'Last known-good point: {ref} ({ago})',
    m: '{n}m ago', h: '{n}h ago', d: '{n}d ago',
    rethinkUsage: 'usage: rethink <id|active> "<new root-cause hypothesis>"', unknown: 'unknown id {id}',
    rethinkOk: 'Recorded. Edits are unblocked for {id} until it fails again.',
    annotateUsage: 'usage: annotate <id> <attempt-number> "<why it failed>"', saved: 'Saved.',
    mutedOk: 'Muted {id}.', unmutedOk: 'Unmuted {id}.', forgotOk: 'Forgot {id}.',
    tooShort: 'Write a real hypothesis: what is the root cause, and how does it differ from the failed attempts? (at least a few words)',
    noGood: 'No known-good point yet (it is recorded when a check passes inside a git repository).',
    noGit: 'No known-good point usable here (git not available).',
    wouldChange: 'Rolling back would change:', noDiff: '(no differences)',
    refuse: 'Refusing: rollback needs --yes, and only after the user agreed.', noGoodApply: 'No known-good point recorded.',
    rolled: 'Rolled back to {ref}. Your previous state is saved; to bring it back: {restore}',
  },
  tr: {
    empty: 'Henüz tekrar eden hata kaydı yok.', open: 'AÇIK', resolved: 'çözüldü', muted: 'susturuldu',
    st_failed: 'başarısız', st_passed: 'geçti', st_open: 'açık', pseudo_git: 'git komutu', pseudo_script: 'betik', pseudo_patch: 'patch',
    hyp: 'tahmin', good: 'Son sağlam nokta: {ref} ({ago})',
    m: '{n} dk önce', h: '{n} sa önce', d: '{n} gün önce',
    rethinkUsage: 'kullanım: rethink <id|active> "<yeni kök neden tahmini>"', unknown: 'bilinmeyen kimlik {id}',
    rethinkOk: 'Kaydedildi. {id} tekrar başarısız olana kadar düzenlemeler serbest.',
    annotateUsage: 'kullanım: annotate <id> <deneme-no> "<neden olmadı>"', saved: 'Kaydedildi.',
    mutedOk: '{id} susturuldu.', unmutedOk: '{id} yeniden açıldı.', forgotOk: '{id} silindi.',
    tooShort: 'Gerçek bir tahmin yaz: kök neden ne, başarısız denemelerden farkı ne? (en az birkaç kelime)',
    noGood: 'Henüz sağlam nokta yok (bir git deposunda kontrol geçince kaydedilir).',
    noGit: 'Burada kullanılabilir sağlam nokta yok (git yok).',
    wouldChange: 'Geri almak şunları değiştirir:', noDiff: '(fark yok)',
    refuse: 'Reddedildi: geri alma --yes ister, o da yalnızca kullanıcı onayladıktan sonra.', noGoodApply: 'Kayıtlı sağlam nokta yok.',
    rolled: '{ref} hâline geri alındı. Önceki durum saklandı; geri getirmek için: {restore}',
  },
};
const cfg = loadConfig(cwd);
const lang = cfg.language;
const T = (k, v = {}) => (M[lang]?.[k] ?? M.en[k]).replace(/\{(\w+)\}/g, (_, x) => String(v[x] ?? ''));

const out = (s) => process.stdout.write(s + '\n');
const die = (s) => { process.stderr.write(s + '\n'); process.exit(1); };

const l = loadLedger(cwd);
// "active" = the error that is pausing edits right now, else the most recent one.
const resolveId = (id) => (id === 'active' || !id ? (lockingEntry(l, null, cfg)?.id ?? l.active) : id);
// Projects that never failed keep their known-good point in git only.
l.good ??= readGood(cwd);
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? T('m', { n: m }) : m < 2880 ? T('h', { n: Math.round(m / 60) }) : T('d', { n: Math.round(m / 1440) });
};
const goodLine = () => T('good', { ref: l.good.ref.slice(0, 10), ago: ago(l.good.at) });

switch (cmd) {
  case 'status': {
    const list = Object.values(l.entries).sort((a, b) => b.lastAt - a.lastAt);
    if (!list.length) { out(T('empty')); break; }
    for (const e of list) {
      const state = e.resolved ? T('resolved') : e.muted ? T('muted') : T('open');
      out(`${e.id === l.active ? '▶' : ' '} ${e.id}  ×${e.count}  ${state}  ${ago(e.lastAt)}  ${e.label}`);
      e.attempts.forEach((a, i) => {
        if (a.status === 'open' && !a.files.length) return;
        const files = a.files.map((f) => (/^\((git|script|patch)\)$/.test(f) ? T(`pseudo_${f.slice(1, -1)}`) : f));
        out(`     #${i + 1} ${T(`st_${a.status}`).padEnd(9)} ${files.join(', ')}${a.why ? `  — ${a.why}` : ''}`);
      });
      for (const h of e.hypotheses || []) out(`     ${T('hyp')} @${h.atCount}: ${h.text}`);
    }
    if (l.good) out(`\n${goodLine()}`);
    break;
  }
  case 'rethink': {
    const [id, ...text] = rest;
    const real = resolveId(id);
    const hyp = text.join(' ').trim();
    if (!real || !hyp) die(T('rethinkUsage'));
    if (hyp.length < 15 || hyp.split(/\s+/).length < 3) die(T('tooShort'));
    if (!recordRethink(l, real, hyp, Date.now())) die(T('unknown', { id: real }));
    saveLedger(cwd, l);
    out(T('rethinkOk', { id: real }));
    break;
  }
  case 'annotate': {
    const [id, n, ...why] = rest;
    if (!annotate(l, resolveId(id), Number(n) - 1, why.join(' '))) die(T('annotateUsage'));
    saveLedger(cwd, l);
    out(T('saved'));
    break;
  }
  case 'mute':
  case 'unmute':
  case 'forget': {
    const id = resolveId(rest[0]);
    const ok = { mute, unmute, forget }[cmd](l, id);
    if (!ok) die(T('unknown', { id: rest[0] }));
    saveLedger(cwd, l);
    out(T(`${cmd}${cmd === 'forget' ? '' : 'd'}Ok`.replace('forgetOk', 'forgotOk'), { id }));
    break;
  }
  case 'rollback-info': {
    if (!l.good) { out(T('noGood')); break; }
    const diff = describeRollback(cwd, l.good.ref);
    if (diff === null) { out(T('noGit')); break; }
    out(`${goodLine()}\n${T('wouldChange')}\n${diff === '(no differences)' ? T('noDiff') : translateStat(diff, lang)}`);
    break;
  }
  case 'rollback-apply': {
    if (!yes) die(T('refuse'));
    if (!l.good) die(T('noGoodApply'));
    try {
      const { restore } = applyRollback(cwd, l.good.ref);
      out(T('rolled', { ref: l.good.ref.slice(0, 10), restore }));
    } catch (e) {
      die(String(e.message || e));
    }
    break;
  }
  default:
    die('usage: cli.mjs status | rethink <id|active> <text> | annotate <id> <n> <why> | rollback-info | rollback-apply --yes | mute <id> | unmute <id> | forget <id> [--cwd dir]');
}
