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
    hyp: 'Earlier hypotheses: {list}',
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
    hyp: 'Önceki tahminler: {list}',
    block: 'Déjà Vu: düzenlemeler durduruldu. "{label}" ({id}) {count} kez başarısız oldu ve aynı tür düzeltme tekrar ediyor. Yama yapmayı bırak. /deja-vu:rethink çalıştır (ya da {cli} rethink {id} "<yeni kök neden tahmini ve başarısız denemelerden farkı>"), sonra devam et.',
    rollback: ' {count} kez başarısız oldu: kullanıcıya son çalışan hâle dönmeyi öner (/deja-vu:rollback) — önce kullanıcıya sor, kendi başına geri alma.',
    nudge: 'Déjà Vu: bu kontrolün sonucu bir boru, yönlendirme ya da arkadan gelen komut yüzünden gizlendi — hidden (`{check}`), geçip geçmediği anlaşılamadı. Kontrolleri `| tail`, `| grep` ya da `; …` olmadan çalıştır (stderr gerekiyorsa sadece `2>&1` kullan) ki tekrar eden hatalar yakalansın.',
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

export function historyText(e, lang = 'en', offerRollback = false) {
  const failed = e.attempts.filter((a) => a.status === 'failed');
  const latest = e.lastLabel && e.lastLabel !== e.label ? t('latest', lang, { msg: short(e.lastLabel, 100) }) : '';
  const lines = [t('head', lang, { count: e.count, id: e.id, label: e.label, latest, check: e.check })];
  if (failed.length) {
    lines.push(t('tried', lang));
    failed.slice(-5).forEach((a) => {
      const n = e.attempts.indexOf(a) + 1;
      lines.push(t('attempt', lang, {
        n,
        files: short(a.files.join(', ') || '-', 90),
        summary: a.summary.length ? ` (${short(a.summary.join('; '), 90)})` : '',
        why: a.why ? t('because', lang, { why: short(a.why, 120) }) : '',
      }));
    });
    if (failed.some((a) => !a.why)) lines.push(t('noWhy', lang, { id: e.id }));
  }
  if (e.hypotheses?.length) lines.push(t('hyp', lang, { list: short(e.hypotheses.map((h) => h.text).join(' | '), 200) }));
  lines.push(t('rule', lang) + (offerRollback ? t('rollback', lang, { count: e.count }) : ''));
  // keep the actionable rule even if we must cut the middle
  const full = lines.join('\n');
  if (full.length <= MAX) return full;
  const tail = '\n' + lines.slice(-1)[0];
  return cap(lines.slice(0, -1).join('\n').slice(0, MAX - tail.length - 1) + '…' + tail);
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

export function nudgeText(check, lang = 'en') {
  return t('nudge', lang, { check: short(String(check), 80) });
}
