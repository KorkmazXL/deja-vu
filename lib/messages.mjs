// Every text Déjà Vu shows to Claude or the user, in English and Turkish.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'cli.mjs');
export const CLI = `node "${CLI_PATH}"`;
const MAX = 1200;

const S = {
  en: {
    head: 'Déjà Vu: this error has come back {count} times ({id}): "{label}"{latest} (check: `{check}`).',
    latest: ' — latest: "{msg}"',
    tried: 'Already tried and failed:',
    attempt: '{n}. edited {files}{summary}{why}',
    because: ' — failed because: {why}',
    noWhy: 'For each attempt without a reason, record why it failed: {cli} annotate {id} <attempt-number> "<why>".',
    rule: 'Do NOT repeat or re-skin these approaches. Find the root cause before editing.',
    hyp: 'Latest hypothesis{of}: {text}',
    hypOf: ' (of {n})',
    more: '(+{n} earlier attempts: {cli} status)',
    pseudo_git: 'git command', pseudo_script: 'script', pseudo_patch: 'patch',
    nudgeFailed: 'Déjà Vu: this check failed, but its output was hidden by a pipe or a redirect (`{check}`), so Déjà Vu can\'t tell which error it was. Run it again without `| …` or `> file` so repeats are caught.',
    block: 'Déjà Vu: edits paused. "{label}" ({id}) failed {count} times and the same kind of fix keeps coming back. Stop patching. Run /deja-vu:rethink (or {cli} rethink {id} "<new root-cause hypothesis and how it differs from every failed attempt>"), then continue.',
    rollback: ' It has failed {count} times: offer the user a rollback to the last known-good state (/deja-vu:rollback) — ask the user first, never roll back on your own.',
    nudge: 'Déjà Vu: this check\'s result was hidden by a pipe, a redirect or a trailing command (`{check}`), so Déjà Vu could not tell whether it passed. Run checks without `| tail`, `| grep` or `; …` (use `2>&1` alone if you need stderr) so repeated failures are caught.',
    session: 'Déjà Vu: {n} unresolved repeating error(s) in this project. Run /deja-vu:status before fixing failures — it lists the fixes that already failed. If an error comes back, edits pause again.',
    sessionOther: 'Déjà Vu: unresolved repeating errors in {list}. Before fixing failures there, run /deja-vu:status from that folder — it lists the fixes that already failed. If an error comes back, edits pause again.',
  },
  tr: {
    head: 'Déjà Vu: bu hata {count} kez geri geldi ({id}): "{label}"{latest} (kontrol: `{check}`).',
    latest: ' — son: "{msg}"',
    tried: 'Bunlar daha önce denendi ve işe yaramadı:',
    attempt: '{n}. değişen dosyalar: {files}{summary}{why}',
    because: ' — neden olmadı: {why}',
    noWhy: 'Nedeni yazılmamış her deneme için nedenini kaydet: {cli} annotate {id} <deneme-no> "<neden>".',
    rule: 'Bu yaklaşımları TEKRARLAMA, kılık değiştirip yeniden deneme. Düzenlemeden önce kök nedeni bul.',
    hyp: 'Son tahmin{of}: {text}',
    hypOf: ' ({n} tahminden)',
    more: '(+{n} önceki deneme: {cli} status)',
    pseudo_git: 'git komutu', pseudo_script: 'betik', pseudo_patch: 'patch',
    nudgeFailed: 'Déjà Vu: bu kontrol başarısız oldu ama çıktısı bir boru ya da yönlendirme yüzünden gizlendi (`{check}`), hangi hata olduğu anlaşılamadı. Tekrar eden hataların yakalanması için `| …` ya da `> dosya` olmadan yeniden çalıştır.',
    block: 'Déjà Vu: düzenlemeler durduruldu. "{label}" ({id}) {count} kez başarısız oldu ve aynı tür düzeltme tekrar ediyor. Yama yapmayı bırak. /deja-vu:rethink çalıştır (ya da {cli} rethink {id} "<yeni kök neden tahmini ve başarısız denemelerden farkı>"), sonra devam et.',
    rollback: ' {count} kez başarısız oldu: kullanıcıya son çalışan hâle dönmeyi öner (/deja-vu:rollback) — önce kullanıcıya sor, kendi başına geri alma.',
    nudge: 'Déjà Vu: bu kontrolün sonucu bir boru, yönlendirme ya da arkadan gelen komut yüzünden gizlendi (`{check}`), geçip geçmediği anlaşılamadı. Kontrolleri `| tail`, `| grep` ya da `; …` olmadan çalıştır (stderr gerekiyorsa sadece `2>&1` kullan) ki tekrar eden hatalar yakalansın.',
    session: 'Déjà Vu: bu projede çözülmemiş {n} tekrar eden hata var. Hata düzeltmeden önce /deja-vu:status çalıştır — işe yaramamış düzeltmeleri listeler. Hata geri gelirse düzenlemeler yeniden durur.',
    sessionOther: 'Déjà Vu: şu projelerde çözülmemiş tekrar eden hatalar var: {list}. Orada hata düzeltmeden önce o klasörden /deja-vu:status çalıştır — işe yaramamış düzeltmeleri listeler. Hata geri gelirse düzenlemeler yeniden durur.',
  },
};

export function t(key, lang, vars = {}) {
  const table = S[lang] ?? S.en;
  const tpl = table[key] ?? S.en[key] ?? key;
  return tpl.replace(/\{(\w+)\}/g, (_, k) => (k === 'cli' ? CLI : String(vars[k] ?? '')));
}

const cap = (s) => (s.length <= MAX ? s : s.slice(0, MAX - 1) + '…');
const short = (s, n) => (s.length <= n ? s : s.slice(0, n - 1) + '…');

const fileNames = (files, lang) => files.map((f) => (/^\((git|script|patch)\)$/.test(f) ? t(`pseudo_${f.slice(1, -1)}`, lang) : f));

// The note shown when an error comes back. Must-keep lines first (what it is, the
// annotate hint, the newest hypothesis, the rule); failed attempts fill what's left,
// newest first.
export function historyText(e, lang = 'en', offerRollback = false) {
  const failed = e.attempts.filter((a) => a.status === 'failed');
  const latest = e.lastLabel && e.lastLabel !== e.label ? t('latest', lang, { msg: short(e.lastLabel, 80) }) : '';
  const head = t('head', lang, { count: e.count, id: e.id, label: short(e.label, 110), latest, check: short(String(e.check), 60) });
  const tail = [];
  if (failed.some((a) => !a.why)) tail.push(t('noWhy', lang, { id: e.id }));
  const hyps = e.hypotheses ?? [];
  if (hyps.length) tail.push(t('hyp', lang, { of: hyps.length > 1 ? t('hypOf', lang, { n: hyps.length }) : '', text: short(hyps.at(-1).text, 160) }));
  tail.push(t('rule', lang) + (offerRollback ? t('rollback', lang, { count: e.count }) : ''));
  let budget = MAX - head.length - tail.join('\n').length - 2;
  const shown = [];
  if (failed.length) {
    budget -= t('tried', lang).length + 1;
    for (const a of failed.slice().reverse()) {
      const line = t('attempt', lang, {
        n: e.attempts.indexOf(a) + 1,
        files: short(fileNames(a.files, lang).join(', ') || '-', 80),
        summary: a.summary.length ? ` (${short(a.summary.join('; '), 70)})` : '',
        why: a.why ? t('because', lang, { why: short(a.why, 110) }) : '',
      });
      if (line.length + 1 > budget - 60) break; // keep room for the "+N earlier" line
      shown.unshift(line);
      budget -= line.length + 1;
    }
  }
  const lines = [head];
  if (failed.length) {
    lines.push(t('tried', lang));
    if (shown.length < failed.length) lines.push(t('more', lang, { n: failed.length - shown.length }));
    lines.push(...shown);
  }
  return cap([...lines, ...tail].join('\n'));
}

export function blockText(e, lang = 'en', offerRollback = false) {
  let s = t('block', lang, { label: short(e.label, 100), id: e.id, count: e.count });
  if (offerRollback) s += t('rollback', lang, { count: e.count });
  return cap(s);
}

export function sessionText(open, lang = 'en', others = []) {
  const parts = [];
  if (open.length) parts.push(t('session', lang, { n: open.length }));
  if (others.length) parts.push(t('sessionOther', lang, { list: others.map((o) => `${o.root} (${o.n})`).join(', ') }));
  return parts.join('\n');
}

export function nudgeText(check, lang = 'en', failed = false) {
  return t(failed ? 'nudgeFailed' : 'nudge', lang, { check: short(String(check), 80) });
}

// git's "2 files changed, 3 insertions(+), 1 deletion(-)" in the user's language.
export function translateStat(text, lang = 'en') {
  if (lang !== 'tr') return text;
  return String(text)
    .replace(/(\d+) files? changed/g, '$1 dosya değişti')
    .replace(/(\d+) insertions?\(\+\)/g, '$1 ekleme(+)')
    .replace(/(\d+) deletions?\(-\)/g, '$1 silme(-)');
}
