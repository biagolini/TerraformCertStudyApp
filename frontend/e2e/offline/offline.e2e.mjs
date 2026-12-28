// End-to-end offline-first acceptance test against the production build
// (service worker on), in WebKit (Safari's engine) and Chromium.
// The app talks to serve.mjs (a mock API + S3 on localhost:4311), so airplane
// mode (context.setOffline) cuts every request at the network level.
// Run from frontend/: see e2e/offline/README.md.
import { webkit, chromium } from 'playwright';

import fs from 'node:fs'; import path from 'node:path';
const env = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'src', 'environments', 'environment.ts'), 'utf8');
const CLIENT_ID = /clientId:\s*'([^']+)'/.exec(env)[1];
const APP = 'http://localhost:4311';
const srv = async (path) => (await fetch(APP + path)).json();
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const exp = Math.floor(Date.now() / 1000) + 3600 * 24;
const jwt = (claims) => `${b64({ alg: 'none', kid: 'x' })}.${b64(claims)}.sig`;
const idToken = jwt({ sub: 'e2e-user', email: 'student@example.com', exp, iat: exp - 3600, token_use: 'id', aud: CLIENT_ID });
const accessToken = jwt({ sub: 'e2e-user', exp, iat: exp - 3600, token_use: 'access', client_id: CLIENT_ID, username: 'e2e-user' });

const now = Date.now();
const q = (n) => ({
  id: `q${n}`, packId: 'p1', bankId: 'b1', title: `Sample question ${n}`, domain: 'Domain 1', stem: `Which option is right in sample ${n}?`,
  alternatives: [
    { letter: 'A', text: `Right answer ${n}`, isCorrect: true, comment: 'Because.' },
    { letter: 'B', text: `Wrong answer ${n}`, isCorrect: false, comment: 'No.' },
  ],
  metadata: { topics: [], relatedServices: [] }, createdAt: now - n, updatedAt: now - n,
});
const server = {
  packName: 'Sample Certification',
  questions: [q(1), q(2), q(3)],
  writes: [],
};
const dataset = () => ({
  packs: [{ id: 'p1', name: server.packName, code: 'SMP-001', provider: 'aws', description: 'Sample', version: '1', color: '#6c5ce7',
    domains: [{ name: 'Domain 1', description: '', weight: 100, order: 1 }], examDurationMinutes: 60, examTotalQuestions: 3, createdAt: now, updatedAt: now }],
  banks: [{ id: 'b1', packId: 'p1', author: 'Instructor A', version: 'Set 1', createdAt: now, updatedAt: now }],
  authors: [], questions: server.questions, scripts: [], chats: [], notes: [],
  settings: { activePackId: 'p1', interfaceLanguage: 'en' },
  profile: { name: 'Student', headline: '', bio: '', experienceLevel: 'intermediate', linkedinUrl: '', githubUrl: '', interests: ['aws'], otherInterests: '', tracks: {}, studyGoal: 'certification' },
});

async function mockApi(context) {
  await context.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ body: '', contentType: 'text/css' }));
}
const cors = () => ({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' });

function seedSession(context) {
  const p = `CognitoIdentityServiceProvider.${CLIENT_ID}`;
  return context.addInitScript(([p, idToken, accessToken]) => {
    if (localStorage.getItem(`${p}.LastAuthUser`)) return;
    localStorage.setItem(`${p}.LastAuthUser`, 'e2e-user');
    localStorage.setItem(`${p}.e2e-user.idToken`, idToken);
    localStorage.setItem(`${p}.e2e-user.accessToken`, accessToken);
    localStorage.setItem(`${p}.e2e-user.refreshToken`, 'refresh');
    localStorage.setItem(`${p}.e2e-user.clockDrift`, '0');
  }, [p, idToken, accessToken]);
}

const results = [];
// Playwright route handlers answer even when the context is offline, so the
// mocks honour airplane mode themselves.
let airplane = false;
async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push(`  PASS  ${name} (${Date.now() - t} ms)`);
  } catch (err) {
    results.push(`  FAIL  ${name}: ${err.message.split('\n')[0]}`);
    throw err;
  }
}

async function run(browserType, label) {
  await srv('/__reset');
  console.log(`\n== ${label} ==`);
  results.length = 0;
  const browser = await browserType.launch();
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  await mockApi(context);
  await seedSession(context);
  let page = await context.newPage();
  const logs = [];
  page.on('console', (m) => (m.text().startsWith('[sync]') || m.type()==='error') && logs.push(m.type()+' '+m.text().slice(0,160)));
  try {
    await step('open online: app starts and shows the data', async () => {
      await page.goto(APP + '/');
      await page.getByText('Sample Certification').first().waitFor({ timeout: 20000 });
    });
    await step('service worker installed and controls the page', async () => {
      await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.ready, null, { timeout: 15000 });
      // Let the worker finish caching the app shell (prefetch group).
      await page.waitForFunction(async () => {
        const keys = await caches.keys();
        for (const k of keys) {
          if (!k.includes('assets:app:cache')) continue;
          const n = (await (await caches.open(k)).keys()).length;
          if (n > 10) return true;
        }
        return false;
      }, null, { timeout: 30000, polling: 500 });
      await page.reload();
      await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
    });

    await context.setOffline(true);
    await step('airplane mode: reload starts the app and loads local data', async () => {
      await page.reload();
      await page.getByText('Sample Certification').first().waitFor({ timeout: 15000 });
    });
    await step('airplane mode: close the app and open it again in a new tab', async () => {
      await page.close();
      page = await context.newPage();
      page.on('console', (m) => (m.text().startsWith('[sync]') || m.type()==='error') && logs.push(m.type()+' '+m.text().slice(0,160)));
      await page.goto(APP + '/');
      await page.getByText('Sample Certification').first().waitFor({ timeout: 15000 });
    });
    await step('airplane mode: start a mock exam and answer a question', async () => {
      await page.goto(APP + '/exam/p1/quiz');
      await page.getByRole('button', { name: 'Start quiz' }).click({ timeout: 15000 });
      await page.locator('.option-card').first().click({ timeout: 10000 });
      await page.waitForTimeout(800);
    });
    await step('airplane mode: browser closed abruptly, the answer survives', async () => {
      await page.close({ runBeforeUnload: false });
      page = await context.newPage();
      page.on('console', (m) => (m.text().startsWith('[sync]') || m.type()==='error') && logs.push(m.type()+' '+m.text().slice(0,160)));
      await page.goto(APP + '/exam/p1/quiz');
      await page.getByRole('button', { name: 'Resume' }).first().waitFor({ timeout: 15000 });
    });
    await step('no write reached the API while offline', async () => {
      const { writes } = await srv('/__state');
      if (writes.some((w) => w.includes('/attempts/'))) throw new Error('an attempt write went out while offline');
    });

    await context.setOffline(false);
    await step('connection back: pending answer is pushed automatically', async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      const t = Date.now();
      let writes = [];
      while (!(writes = (await srv('/__state')).writes).some((w) => w.startsWith('PUT /data/attempts/'))) {
        if (Date.now() - t > 20000) throw new Error(`no attempt PUT; writes=${writes.join(',')}`);
        await page.waitForTimeout(300);
      }
    });
    await step('change on another device + manual sync: UI updates without restart', async () => {
      await srv('/__rename?to=' + encodeURIComponent('Renamed On Another Device'));
      await page.goto(APP + '/settings');
      await page.getByRole('button', { name: 'Sync now' }).click({ timeout: 15000 });
      await page.waitForTimeout(1500);
      // In-app navigation (no reload): the new name must already be in memory.
      await page.evaluate(() => { history.pushState({}, '', '/'); dispatchEvent(new PopStateEvent('popstate')); });
      await page.getByText('Renamed On Another Device').first().waitFor({ timeout: 15000 });
    });
  } catch {
    await page.screenshot({ path: path.join(import.meta.dirname, `fail-${label.split(' ')[0]}.png`) }).catch(() => {});
  } finally {
    console.log(results.join('\n'));
    console.log('  sync log (last 8):\n   ' + logs.slice(-14).join('\n   '));
    await browser.close();
  }
  return !results.some((r) => r.includes('FAIL'));
}

const okWebkit = await run(webkit, 'WebKit (Safari engine)');
const okChromium = await run(chromium, 'Chromium (Chrome, Edge, Android)');
process.exit(okWebkit && okChromium ? 0 : 1);
