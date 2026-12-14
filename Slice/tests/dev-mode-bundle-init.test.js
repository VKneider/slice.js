import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');

function createDomStubs() {
   const windowStub = {
      location: { pathname: '/', origin: 'http://localhost:3001' },
      addEventListener() {},
   };
   const documentStub = {
      head: { appendChild() {}, querySelector() { return null; } },
      body: { appendChild() {}, dataset: {} },
      documentElement: { setAttribute() {}, dataset: {} },
      createElement() { return { appendChild() {}, innerHTML: '', id: '', style: {} }; },
      createTextNode() { return {}; },
      addEventListener() {},
      querySelector() { return null; },
      getElementById() { return null; },
   };
   return { windowStub, documentStub };
}

function baseSliceConfig() {
   return {
      paths: { routesFile: '/routes.js', components: {} },
      themeManager: { enabled: false },
      stylesManager: { requestedStyles: [] },
      logger: { enabled: false },
      debugger: { enabled: false },
      loading: { enabled: false },
      events: { enabled: false },
      context: { enabled: false },
   };
}

let loaderRegistered = false;
let loaderTempDir = null;

async function ensureLoader() {
   if (loaderRegistered) return;
   loaderTempDir = await mkdtemp(path.join(tmpdir(), 'slice-dev-bundle-loader-'));
   const loaderPath = path.join(loaderTempDir, 'loader.mjs');
   const sliceRootUrl = pathToFileURL(path.join(repoRoot, 'Slice')).href;
   await writeFile(
      loaderPath,
      `export async function resolve(specifier, context, nextResolve) {
   if (specifier === '/Components/components.js') {
      return { shortCircuit: true, url: 'data:text/javascript,export default {};' };
   }
   if (specifier === '/routes.js') {
      return { shortCircuit: true, url: 'data:text/javascript,export default [];' };
   }
   if (specifier.startsWith('/Slice/')) {
      return { shortCircuit: true, url: ${JSON.stringify(sliceRootUrl)} + specifier.slice('/Slice'.length) };
   }
   return nextResolve(specifier, context);
}
`,
      'utf8'
   );
   register(pathToFileURL(loaderPath).href);
   loaderRegistered = true;
}

test.after(async () => {
   if (loaderTempDir) {
      await rm(loaderTempDir, { recursive: true, force: true });
   }
});

test('Slice init skips /bundles/bundle.config.json in development mode and logs no bundle errors', async () => {
   await ensureLoader();

   const originalWindow = globalThis.window;
   const originalDocument = globalThis.document;
   const originalFetch = globalThis.fetch;
   const originalAlert = globalThis.alert;
   const originalSliceDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'slice');
   const originalConsoleError = console.error;

   const fetchedUrls = [];
   const consoleErrors = [];

   try {
      const { windowStub, documentStub } = createDomStubs();
      globalThis.window = windowStub;
      Object.defineProperty(globalThis, 'slice', {
         configurable: true,
         get() { return globalThis.window?.slice; },
         set(value) {
            if (!globalThis.window) globalThis.window = {};
            globalThis.window.slice = value;
         },
      });
      globalThis.document = documentStub;
      globalThis.alert = () => {};
      console.error = (...args) => { consoleErrors.push(args.map(String).join(' ')); };

      globalThis.fetch = async (url) => {
         fetchedUrls.push(url);
         if (url === '/sliceConfig.json') {
            return { ok: true, json: async () => baseSliceConfig() };
         }
         if (url === '/slice-env.json') {
            return { ok: true, json: async () => ({ mode: 'development' }) };
         }
         throw new Error(`Unexpected fetch URL in dev mode: ${url}`);
      };

      const sliceModuleUrl = new URL(`../Slice.js?dev-no-bundle-fetch=${Date.now()}`, import.meta.url).href;
      await import(sliceModuleUrl);

      assert.equal(fetchedUrls.includes('/bundles/bundle.config.json'), false, 'dev mode must not fetch bundle.config.json');
      assert.equal(globalThis.window.slice.isProduction(), false);
      assert.deepEqual(consoleErrors, [], 'dev mode init must not emit console.error logs');
   } finally {
      clearTimeout(globalThis.window?.slice?.router?._autoStartTimeout);
      globalThis.window = originalWindow;
      globalThis.document = originalDocument;
      globalThis.fetch = originalFetch;
      globalThis.alert = originalAlert;
      if (originalSliceDescriptor) {
         Object.defineProperty(globalThis, 'slice', originalSliceDescriptor);
      } else {
         delete globalThis.slice;
      }
      console.error = originalConsoleError;
   }
});

test('Slice init ignores HTML SPA-fallback response for /bundles/bundle.config.json without logging SyntaxError', async () => {
   await ensureLoader();

   const originalWindow = globalThis.window;
   const originalDocument = globalThis.document;
   const originalFetch = globalThis.fetch;
   const originalAlert = globalThis.alert;
   const originalSliceDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'slice');
   const originalConsoleError = console.error;

   const consoleErrors = [];
   let jsonParseCalled = false;

   try {
      const { windowStub, documentStub } = createDomStubs();
      globalThis.window = windowStub;
      Object.defineProperty(globalThis, 'slice', {
         configurable: true,
         get() { return globalThis.window?.slice; },
         set(value) {
            if (!globalThis.window) globalThis.window = {};
            globalThis.window.slice = value;
         },
      });
      globalThis.document = documentStub;
      globalThis.alert = () => {};
      console.error = (...args) => { consoleErrors.push(args.map(String).join(' ')); };

      globalThis.fetch = async (url) => {
         if (url === '/sliceConfig.json') {
            return { ok: true, json: async () => baseSliceConfig() };
         }
         if (url === '/slice-env.json') {
            return { ok: false, status: 404 };
         }
         if (url === '/bundles/bundle.config.json') {
            return {
               ok: true,
               headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
               json: async () => {
                  jsonParseCalled = true;
                  throw new SyntaxError('Unexpected token <');
               },
            };
         }
         throw new Error(`Unexpected fetch URL: ${url}`);
      };

      const sliceModuleUrl = new URL(`../Slice.js?html-fallback-guard=${Date.now()}`, import.meta.url).href;
      await import(sliceModuleUrl);

      assert.equal(jsonParseCalled, false, 'non-JSON response must not invoke response.json()');
      assert.equal(globalThis.window.slice.isProduction(), false);
      assert.deepEqual(consoleErrors, [], 'HTML fallback response must not emit console.error');
   } finally {
      clearTimeout(globalThis.window?.slice?.router?._autoStartTimeout);
      globalThis.window = originalWindow;
      globalThis.document = originalDocument;
      globalThis.fetch = originalFetch;
      globalThis.alert = originalAlert;
      if (originalSliceDescriptor) {
         Object.defineProperty(globalThis, 'slice', originalSliceDescriptor);
      } else {
         delete globalThis.slice;
      }
      console.error = originalConsoleError;
   }
});
