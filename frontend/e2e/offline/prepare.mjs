// Copies frontend/dist to dist-e2e with the API URL pointed at the local mock
// server, and recomputes the service worker's file hashes for the edited copy.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
const here = import.meta.dirname; const dist = path.join(here, '..', '..', 'dist'); const out = path.join(here, 'dist-e2e');
const env = fs.readFileSync(path.join(here, '..', '..', 'src', 'environments', 'environment.ts'), 'utf8');
const api = /apiUrl:\s*'([^']+)'/.exec(env)[1];
fs.rmSync(out, { recursive: true, force: true }); fs.cpSync(dist, out, { recursive: true });
for (const f of fs.readdirSync(out).filter((f) => f.endsWith('.js'))) {
  const p = path.join(out, f); const s = fs.readFileSync(p, 'utf8');
  if (s.includes(api)) fs.writeFileSync(p, s.split(api).join('http://localhost:4311/api'));
}
const ngsw = path.join(out, 'ngsw.json'); const j = JSON.parse(fs.readFileSync(ngsw, 'utf8'));
for (const k of Object.keys(j.hashTable)) j.hashTable[k] = crypto.createHash('sha1').update(fs.readFileSync(path.join(out, k))).digest('hex');
fs.writeFileSync(ngsw, JSON.stringify(j, null, 2));
console.log('dist-e2e ready');
