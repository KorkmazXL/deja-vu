import fs from 'node:fs';
import path from 'node:path';

export const DEFAULTS = { thresholds: { inject: 2, block: 3, rollback: 5 }, language: 'en', extraChecks: [] };

export function loadConfig(cwd) {
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(path.join(cwd, '.dejavu', 'config.json'), 'utf8')) || {};
  } catch { /* defaults */ }
  const language = user.language || process.env.DEJAVU_LANG || DEFAULTS.language;
  return {
    thresholds: { ...DEFAULTS.thresholds, ...(user.thresholds || {}) },
    language: ['en', 'tr'].includes(language) ? language : 'en',
    extraChecks: Array.isArray(user.extraChecks) ? user.extraChecks.filter((x) => typeof x === 'string') : [],
  };
}
