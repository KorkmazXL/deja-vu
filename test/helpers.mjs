// Temp folders for tests, removed when the test process exits.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const made = [];
export const tmp = (prefix = 'dvt-') => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(d);
  return d;
};
process.on('exit', () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

// Keep the cross-project registry out of the real home folder.
process.env.DEJAVU_HOME ??= tmp('dvhome-');
