import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sample from './export-sample.json';

const fx = (n: string) => join(import.meta.dirname, n);

/** Re-creates what `openmausbot export` writes, from the captured sample. */
export function writeExport(out: string) {
  mkdirSync(join(out, 'transcripts'), { recursive: true });
  mkdirSync(join(out, 'files/conversation-49b273d1'), { recursive: true });
  writeFileSync(join(out, 'transcripts/conversation-49b273d1.json'), JSON.stringify(sample.transcript));
  copyFileSync(fx('summary.docx'), join(out, sample.files[0].file));
  return {
    ok: true,
    threadId: sample.threadId,
    transcripts: [{ threadId: sample.threadId, label: 'conversation', file: 'transcripts/conversation-49b273d1.json' }],
    files: sample.files,
  };
}
