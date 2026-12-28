# Offline-first acceptance test

Runs the offline scenarios of `docs/data-loading.md` against the production build, with the service worker on, in WebKit (Safari's engine) and Chromium (Chrome, Edge, Android): open online, airplane mode reload, close and reopen offline, answer a mock-exam question offline, close the tab abruptly, connection back (pending answer pushed), change on another device plus manual sync (UI updates without a restart).

The API and S3 are replaced by `serve.mjs`, which also serves the app, so airplane mode (`context.setOffline`) cuts every request. A fake Cognito session (sample user, no real account) is placed in localStorage.

```bash
cd frontend
npx ng build --configuration=production --base-href="/"
npm i --no-save playwright && npx playwright install webkit chromium   # once, kept out of package.json
node e2e/offline/prepare.mjs
node e2e/offline/serve.mjs &            # mock API + app on http://localhost:4311
node e2e/offline/offline.e2e.mjs        # exits 1 on any failure; screenshots fail-*.png
```

WebKit on macOS is the engine of Safari, not Safari on iOS itself; the iPhone checks in `docs/data-loading.md` still need a real device once.
