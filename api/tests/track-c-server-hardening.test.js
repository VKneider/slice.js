import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';

import { securityMiddleware } from '../framework/securityMiddleware.js';
import { createSliceServer, sliceFallback } from '../framework/server.js';

async function withServer(setupFn, testFn) {
  const prevEnv = process.env.NODE_ENV;
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'slice-sec-'));
  let server = null;
  try {
    const serverOpts = await setupFn(tmp);
    const { app } = createSliceServer({ projectRoot: tmp, ...serverOpts });
    app.use(sliceFallback({ projectRoot: tmp }));
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    await testFn(base, tmp);
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    process.env.NODE_ENV = prevEnv;
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

test('securityMiddleware blocks path traversal under publicPaths and case-insensitive blockedPaths', () => {
  const mw = securityMiddleware();
  const run = (reqPath) => {
    let status = 200;
    let nextCalled = false;
    mw(
      { path: reqPath },
      {
        status(code) { status = code; return this; },
        json() { return this; },
      },
      () => { nextCalled = true; }
    );
    return { status, nextCalled };
  };

  assert.equal(run('/assets/../.env').status, 403);
  assert.equal(run('/public/%2e%2e/secret.txt').status, 403);
  assert.equal(run('/.ENV').status, 403);
  assert.equal(run('/Package.JSON').status, 403);
  assert.equal(run('/Node_Modules/foo/index.js').status, 403);
  assert.equal(run('/assets/logo.png').nextCalled, true);
});

test('production server blocks precompressed .map and disabled slice-events.generated.js, handles malformed URLs, and supports configurable CORS', async () => {
  await withServer(
    async (tmp) => {
      process.env.NODE_ENV = 'production';
      await fsp.mkdir(path.join(tmp, 'src'), { recursive: true });
      await fsp.mkdir(path.join(tmp, 'dist', 'public'), { recursive: true });
      await fsp.mkdir(path.join(tmp, 'dist', 'bundles'), { recursive: true });
      await fsp.mkdir(path.join(tmp, 'dist', 'App'), { recursive: true });

      await fsp.writeFile(
        path.join(tmp, 'src', 'sliceConfig.json'),
        JSON.stringify({ events: { enabled: true, ui: { enabled: false } } })
      );
      await fsp.writeFile(
        path.join(tmp, 'dist', 'sliceConfig.json'),
        JSON.stringify({ events: { enabled: true, ui: { enabled: false } } })
      );
      await fsp.writeFile(path.join(tmp, 'dist', 'App', 'index.html'), '<html><body>ok</body></html>');

      // Put a precompressed .map.br under dist/public/public/ (passes publicPaths in securityMiddleware)
      // and under dist/bundles/, plus slice-events.generated.js inside dist/public/
      await fsp.mkdir(path.join(tmp, 'dist', 'public', 'public'), { recursive: true });
      await fsp.writeFile(path.join(tmp, 'dist', 'public', 'public', 'leak.js.map'), '{"version":3}');
      await fsp.writeFile(
        path.join(tmp, 'dist', 'public', 'public', 'leak.js.map.br'),
        zlib.brotliCompressSync(Buffer.from('{"version":3}'))
      );
      await fsp.writeFile(path.join(tmp, 'dist', 'bundles', 'app.js.map'), '{"version":3}');
      await fsp.writeFile(
        path.join(tmp, 'dist', 'bundles', 'app.js.map.br'),
        zlib.brotliCompressSync(Buffer.from('{"version":3}'))
      );
      await fsp.writeFile(path.join(tmp, 'dist', 'public', 'slice-events.generated.js'), 'export default {};');
      await fsp.writeFile(
        path.join(tmp, 'dist', 'public', 'slice-events.generated.js.br'),
        zlib.brotliCompressSync(Buffer.from('export default {};'))
      );

      return { cors: { origin: 'https://app.example.com', credentials: true } };
    },
    async (base) => {
      // 1. Precompressed .map.br must NOT bypass securityMiddleware (403) OR production blocklist (404 under /public/)
      const bundleMapRes = await fetch(`${base}/bundles/app.js.map`, {
        headers: { 'Accept-Encoding': 'br, gzip' },
      });
      assert.equal(bundleMapRes.status, 403);

      const publicMapRes = await fetch(`${base}/public/leak.js.map`, {
        headers: { 'Accept-Encoding': 'br, gzip' },
      });
      assert.equal(publicMapRes.status, 404);

      // 2. slice-events.generated.js in dist/public/ (and its .br) must be 404 when events.ui.enabled is false
      const evtRes = await fetch(`${base}/slice-events.generated.js`, {
        headers: { 'Accept-Encoding': 'br, gzip' },
      });
      assert.equal(evtRes.status, 404);

      // 3. Malformed URL encoding returns 400 cleanly instead of crashing
      const badRes = await fetch(`${base}/%ZZ.js`);
      assert.equal(badRes.status, 400);

      // 4. Configurable CORS includes PATCH and custom origin/credentials
      const optRes = await fetch(`${base}/sliceConfig.json`, { method: 'OPTIONS' });
      assert.equal(optRes.status, 200);
      assert.equal(optRes.headers.get('access-control-allow-origin'), 'https://app.example.com');
      assert.equal(optRes.headers.get('access-control-allow-credentials'), 'true');
      assert.match(optRes.headers.get('access-control-allow-methods') || '', /PATCH/);
    }
  );
});

test('createSliceServer({ cors: false }) disables built-in CORS headers', async () => {
  await withServer(
    async (tmp) => {
      process.env.NODE_ENV = 'development';
      await fsp.mkdir(path.join(tmp, 'src', 'App'), { recursive: true });
      await fsp.writeFile(path.join(tmp, 'src', 'sliceConfig.json'), JSON.stringify({}));
      await fsp.writeFile(path.join(tmp, 'src', 'App', 'index.html'), '<html><body>dev</body></html>');
      return { cors: false };
    },
    async (base) => {
      const res = await fetch(`${base}/slice-env.json`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('access-control-allow-origin'), null);

      // Malformed percent-encoding in dev JS rewriter returns 400 cleanly
      const badDev = await fetch(`${base}/%ZZ.js`);
      assert.equal(badDev.status, 400);
    }
  );
});
