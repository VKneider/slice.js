import { register } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

register(new URL('./fixtures/real-runtime-loader.mjs', import.meta.url));

const { default: Router } = await import('../Components/Structural/Router/Router.js');
const { default: EventManager } = await import('../Components/Structural/EventManager/EventManager.js');
const { default: ContextManager } = await import('../Components/Structural/ContextManager/ContextManager.js');
const { default: Controller } = await import('../Components/Structural/Controller/Controller.js');
const { default: StylesManager } = await import('../Components/Structural/StylesManager/StylesManager.js');
const { default: ThemeManager } = await import('../Components/Structural/StylesManager/ThemeManager/ThemeManager.js');
const { default: Slice } = await import('../Slice.js');

function createMockLogger() {
   const errors = [];
   const warnings = [];
   return {
      errors,
      warnings,
      info() {},
      logInfo() {},
      logWarning(comp, msg) { warnings.push({ comp, msg }); },
      warning(comp, msg) { warnings.push({ comp, msg }); },
      logError(comp, msg, err) { errors.push({ comp, msg, err }); },
      error(comp, msg, err) { errors.push({ comp, msg, err }); },
   };
}

function createFakeDomElement(tagName = 'SLICE-COMP', sliceId = null) {
   const attrs = new Map();
   if (sliceId) attrs.set('slice-id', sliceId);
   const el = {
      tagName,
      sliceId,
      children: [],
      parentElement: null,
      isConnected: true,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      appendChild(child) {
         child.parentElement = this;
         this.children.push(child);
         return child;
      },
      remove() {
         this.isConnected = false;
         if (this.parentElement) {
            const idx = this.parentElement.children.indexOf(this);
            if (idx >= 0) this.parentElement.children.splice(idx, 1);
         }
      },
      querySelectorAll(selector) {
         const out = [];
         const walk = (node) => {
            for (const ch of node.children || []) {
               if (selector === '*' || (selector === '[slice-id]' && (ch.getAttribute?.('slice-id') || ch.sliceId))) {
                  out.push(ch);
               }
               walk(ch);
            }
         };
         walk(this);
         return out;
      },
   };
   return el;
}

test('EventManager._emitFrom handles last-listener self-unsubscribe without crashing and cleans componentSubscriptions', () => {
   const originalSlice = globalThis.slice;
   const logger = createMockLogger();
   try {
      globalThis.slice = {
         logger,
         controller: { activeComponents: new Map([['comp-1', {}], ['comp-2', {}]]) },
      };

      const events = new EventManager();
      let fired = 0;
      let subId;
      subId = events.subscribe('app:ping', () => {
         fired += 1;
         // Unsubscribe the LAST listener mid-emit (previously threw TypeError on .size)
         events.unsubscribe('app:ping', subId);
      }, { component: { sliceId: 'comp-1' } });

      assert.equal(events.componentSubscriptions.get('comp-1')?.size, 1);
      assert.doesNotThrow(() => events.emit('app:ping', { ok: true }));
      assert.equal(fired, 1);
      assert.equal(events.subscriptions.has('app:ping'), false);
      assert.equal(events.componentSubscriptions.has('comp-1'), false, 'componentSubscriptions must be cleaned up on unsubscribe');

      // subscribeOnce also cleans componentSubscriptions after firing
      let onceFired = 0;
      events.subscribeOnce('app:once', () => { onceFired += 1; }, { component: { sliceId: 'comp-2' } });
      assert.equal(events.componentSubscriptions.get('comp-2')?.size, 1);
      events.emit('app:once');
      assert.equal(onceFired, 1);
      assert.equal(events.componentSubscriptions.has('comp-2'), false, 'subscribeOnce must clean componentSubscriptions');
   } finally {
      globalThis.slice = originalSlice;
   }
});

test('ContextManager._isEqual distinguishes Date, RegExp, Set, Map, and Arrays, and destroy() cleans event listeners', () => {
   const originalSlice = globalThis.slice;
   const logger = createMockLogger();
   try {
      const events = new EventManager();
      globalThis.slice = {
         logger,
         events,
         controller: { activeComponents: new Map([['w-1', {}]]) },
      };

      const ctx = new ContextManager();
      assert.equal(ctx._isEqual(new Date(1000), new Date(2000)), false);
      assert.equal(ctx._isEqual(new Date(1000), new Date(1000)), true);
      assert.equal(ctx._isEqual(/abc/i, /def/i), false);
      assert.equal(ctx._isEqual(/abc/i, /abc/i), true);
      assert.equal(ctx._isEqual(new Set([1]), new Set([2])), false);
      assert.equal(ctx._isEqual(new Set([1, 2]), new Set([1, 2])), true);
      assert.equal(ctx._isEqual(new Map([['a', 1]]), new Map([['a', 2]])), false);
      assert.equal(ctx._isEqual(new Map([['a', 1]]), new Map([['a', 1]])), true);
      assert.equal(ctx._isEqual([1, 2], [1, 3]), false);
      assert.equal(ctx._isEqual(NaN, NaN), true);

      // Watch with Date selector actually triggers when Date changes
      ctx.create('filters', { since: new Date(1000) });
      const seen = [];
      ctx.watch('filters', { sliceId: 'w-1' }, (val) => seen.push(val.getTime()), (s) => s.since);
      ctx.setState('filters', { since: new Date(5000) });
      assert.deepEqual(seen, [5000]);

      // destroy() cleans context:filters listeners from EventManager
      assert.equal(events.hasSubscribers('context:filters'), true);
      ctx.destroy('filters');
      assert.equal(events.hasSubscribers('context:filters'), false);
      assert.equal(events.componentSubscriptions.has('w-1'), false);
   } finally {
      globalThis.slice = originalSlice;
   }
});

test('Router popstate enforces beforeEach/afterEach guards and emits router:beforeChange & router:change', async () => {
   const originalSlice = globalThis.slice;
   const originalWindow = globalThis.window;
   const originalDocument = globalThis.document;
   const logger = createMockLogger();

   try {
      const events = new EventManager();
      const listeners = {};
      const historyCalls = [];
      let currentPathname = '/public';
      let currentSearch = '';

      globalThis.window = {
         location: {
            origin: 'http://localhost:3001',
            get pathname() { return currentPathname; },
            get search() { return currentSearch; },
         },
         history: {
            pushState(_s, _t, url) {
               const u = new URL(url);
               currentPathname = u.pathname;
               currentSearch = u.search;
               historyCalls.push({ op: 'push', url });
            },
            replaceState(_s, _t, url) {
               const u = new URL(url);
               currentPathname = u.pathname;
               currentSearch = u.search;
               historyCalls.push({ op: 'replace', url });
            },
         },
         addEventListener(type, fn) { listeners[type] = fn; },
      };

      const appEl = {
         children: [],
         replaceChildren(...nodes) { this.children = nodes; },
      };
      globalThis.document = {
         querySelector(sel) { return sel === '#app' ? appEl : null; },
         querySelectorAll() { return []; },
      };

      const builtViews = new Map();
      globalThis.slice = {
         logger,
         events,
         eventsConfig: { enabled: true },
         routerConfig: { updateTitles: false },
         controller: {
            activeComponents: new Map(),
            getComponent(id) { return builtViews.get(id) || null; },
         },
         async build(name, opts) {
            const view = { name, sliceId: opts.sliceId, props: { params: opts.params } };
            builtViews.set(opts.sliceId, view);
            return view;
         },
         router: null,
      };

      const router = new Router([
         { path: '/public', component: 'PublicView', metadata: { title: 'Public' } },
         { path: '/admin', component: 'AdminView', metadata: { title: 'Admin' } },
         { path: '/login', component: 'LoginView', metadata: { title: 'Login' } },
      ]);
      globalThis.slice.router = router;
      router.renderRoutesInComponent = async () => false;
      router.renderRoutesComponentsInPage = async () => false;

      let loggedIn = false;
      const lifecycleLog = [];
      router.beforeEach((to, from, next) => {
         lifecycleLog.push(`beforeEach:${from.path}->${to.path}`);
         if (to.path === '/admin' && !loggedIn) return next('/login');
         next();
      });
      router.afterEach((to, from) => {
         lifecycleLog.push(`afterEach:${from.path}->${to.path}`);
      });
      events.subscribe('router:beforeChange', ({ to }) => lifecycleLog.push(`beforeEvent:${to.path}`));
      events.subscribe('router:change', ({ to }) => lifecycleLog.push(`afterEvent:${to.path}`));

      await router.start();
      lifecycleLog.length = 0;

      // Simulate Back/Forward popstate onto protected /admin while logged out -> redirected to /login
      currentPathname = '/admin';
      await router._handlePopState();
      assert.equal(currentPathname, '/login');
      assert.ok(lifecycleLog.includes('beforeEach:/public->/admin'));
      assert.ok(lifecycleLog.includes('beforeEvent:/login'));
      assert.ok(lifecycleLog.includes('afterEvent:/login'));
      assert.ok(lifecycleLog.includes('afterEach:/admin->/login'));

      // Now logged in: popstate onto /admin succeeds and fires full lifecycle
      lifecycleLog.length = 0;
      loggedIn = true;
      currentPathname = '/admin';
      await router._handlePopState();
      assert.equal(currentPathname, '/admin');
      assert.ok(lifecycleLog.includes('beforeEach:/login->/admin'));
      assert.ok(lifecycleLog.includes('beforeEvent:/admin'));
      assert.ok(lifecycleLog.includes('afterEvent:/admin'));
      assert.ok(lifecycleLog.includes('afterEach:/login->/admin'));
   } finally {
      globalThis.slice = originalSlice;
      globalThis.window = originalWindow;
      globalThis.document = originalDocument;
   }
});

test('Router handles nested to.metadata, target to.query before pushState, and stale slow handleRoute cancellation', async () => {
   const originalSlice = globalThis.slice;
   const originalWindow = globalThis.window;
   const originalDocument = globalThis.document;
   const logger = createMockLogger();

   try {
      let currentPathname = '/old';
      let currentSearch = '?old=1';
      globalThis.window = {
         location: {
            origin: 'http://localhost:3001',
            get pathname() { return currentPathname; },
            get search() { return currentSearch; },
         },
         history: {
            pushState(_s, _t, url) {
               const u = new URL(url);
               currentPathname = u.pathname;
               currentSearch = u.search;
            },
            replaceState(_s, _t, url) {
               const u = new URL(url);
               currentPathname = u.pathname;
               currentSearch = u.search;
            },
         },
      };

      const appEl = {
         children: [],
         replaceChildren(...nodes) { this.children = nodes; },
      };
      globalThis.document = {
         querySelector(sel) { return sel === '#app' ? appEl : null; },
         querySelectorAll() { return []; },
      };

      let resolveSlow;
      const slowPromise = new Promise((r) => { resolveSlow = r; });

      globalThis.slice = {
         logger,
         routerConfig: { updateTitles: false },
         controller: { getComponent() { return null; } },
         async build(name) {
            if (name === 'SlowView') {
               await slowPromise;
               return { name: 'SlowView' };
            }
            return { name };
         },
         router: null,
      };

      const router = new Router([
         {
            path: '/docs',
            component: 'DocsShell',
            metadata: { title: 'Docs Shell' },
            children: [
               { path: '/search', component: 'SearchLeaf', metadata: { title: 'Search Leaf' } },
            ],
         },
         { path: '/slow', component: 'SlowView' },
         { path: '/fast', component: 'FastView' },
      ]);
      globalThis.slice.router = router;
      router.renderRoutesInComponent = async () => false;
      router.renderRoutesComponentsInPage = async () => false;

      let capturedTo = null;
      let capturedFrom = null;
      router.beforeEach((to, from, next) => {
         capturedTo = to;
         capturedFrom = from;
         next();
      });

      await router.navigate('/docs/search?q=slice');
      assert.deepEqual(capturedFrom.query, { old: '1' });
      assert.deepEqual(capturedTo.query, { q: 'slice' }, 'to.query must read target query string before pushState');
      assert.equal(capturedTo.metadata.title, 'Search Leaf', 'to.metadata must come from nested childRoute');
      assert.equal(currentSearch, '?q=slice');

      // Sequence token: slow route started first must NOT overwrite faster route finished second
      const slowNav = router.handleRoute({ path: '/slow', component: 'SlowView' }, {});
      const fastNav = router.handleRoute({ path: '/fast', component: 'FastView' }, {});
      await fastNav;
      assert.equal(appEl.children[0].name, 'FastView');
      resolveSlow();
      await slowNav;
      assert.equal(appEl.children[0].name, 'FastView', 'stale slow navigation must not overwrite active view');
      assert.equal(router.activeRoute.component, 'FastView');
   } finally {
      globalThis.slice = originalSlice;
      globalThis.window = originalWindow;
      globalThis.document = originalDocument;
   }
});

test('Controller: installUpdate catches sync throws & coalesced awaits, destroyComponent destroys dynamic children, registerBundle sets loaded after chunks & supports shared bundles', async () => {
   const originalSlice = globalThis.slice;
   const logger = createMockLogger();
   try {
      const controller = new Controller();
      const events = new EventManager();
      globalThis.slice = { logger, events, controller };

      // 1. installUpdate catches synchronous throw and keeps Service destroyByContainer safe
      const svc = {
         sliceId: 'svc-1',
         constructor: { name: 'MyService' },
         update() { throw new Error('sync boom'); },
      };
      controller.registerComponent(svc);
      await assert.doesNotReject(() => svc.update());
      assert.equal(logger.errors.length, 1);

      // 2. Coalesced update resolves AFTER second pass finishes
      const order = [];
      let releaseFirst;
      const firstGate = new Promise((r) => { releaseFirst = r; });
      const comp = createFakeDomElement('SLICE-PANEL', 'panel-1');
      comp.constructor = { name: 'Panel' };
      comp.update = async (val) => {
         order.push(`start:${val}`);
         if (val === 1) await firstGate;
         order.push(`end:${val}`);
      };
      controller.registerComponent(comp);
      const p1 = comp.update(1);
      const p2 = comp.update(2);
      releaseFirst();
      await p2;
      assert.deepEqual(order, ['start:1', 'end:1', 'start:2', 'end:2']);
      await p1;

      // 3. destroyComponent destroys dynamically appended Slice children (not in childrenIndex)
      const parent = createFakeDomElement('SLICE-PARENT', 'parent-1');
      parent.constructor = { name: 'Parent' };
      const dynamicChild = createFakeDomElement('SLICE-CHILD', 'child-dyn-1');
      dynamicChild.constructor = { name: 'Child' };
      let childDestroyed = false;
      dynamicChild.beforeDestroy = () => { childDestroyed = true; };

      controller.registerComponent(parent);
      controller.registerComponent(dynamicChild);
      parent.appendChild(dynamicChild); // appended AFTER init(), so not in childrenIndex!

      const count = controller.destroyComponent(parent);
      assert.equal(count, 2);
      assert.equal(childDestroyed, true);
      assert.equal(controller.activeComponents.has('child-dyn-1'), false);

      // 4. Shared bundles lookup + registerBundle timing
      controller.bundleConfig = {
         bundles: {
            critical: { components: ['AppShell'] },
            shared: { 'shared-ui': { components: ['SharedCard'] } },
            routes: { home: { components: ['HomePage'] } },
         },
      };
      assert.equal(controller.getBundleForComponent('SharedCard'), 'shared-ui');
      assert.equal(controller.isComponentFromBundle('SharedCard'), false);
      await controller.registerBundle({
         metadata: { type: 'shared', bundleKey: 'shared-ui', componentCount: 1 },
         components: { SharedCard: { class: class SharedCard {} } },
      });
      assert.equal(controller.isComponentFromBundle('SharedCard'), true);
      assert.deepEqual(controller.getComponentFromBundle('SharedCard'), {
         bundleName: 'shared-ui',
         componentName: 'SharedCard',
      });
   } finally {
      globalThis.slice = originalSlice;
   }
});

test('StylesManager respects saved theme over useBrowserTheme and ThemeManager never caches CSS in localStorage or crashes when storage throws', async () => {
   const originalSlice = globalThis.slice;
   const originalDocument = globalThis.document;
   const originalWindow = globalThis.window;
   const originalLocalStorage = globalThis.localStorage;
   const originalGetComputedStyle = globalThis.getComputedStyle;
   const logger = createMockLogger();

   try {
      const store = new Map([['sliceTheme', 'Light'], ['sliceTheme-Light', '/* STALE */']]);
      globalThis.localStorage = {
         getItem(k) { return store.has(k) ? store.get(k) : null; },
         setItem(k, v) { store.set(k, String(v)); },
      };
      globalThis.window = {
         matchMedia() { return { matches: true }; }, // OS prefers Dark
      };
      globalThis.document = {
         head: { appendChild() {} },
         documentElement: { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } },
         createElement() { return { id: '', textContent: '', appendChild() {} }; },
         querySelector() { return null; },
      };
      globalThis.getComputedStyle = () => ({ getPropertyValue() { return '#ffffff'; } });

      const fetched = [];
      globalThis.slice = {
         logger,
         stylesConfig: { requestedStyles: [] },
         themeConfig: { enabled: true, saveThemeLocally: true, useBrowserTheme: true, defaultTheme: 'Slice' },
         frameworkClasses: { ThemeManager },
         controller: {
            async fetchText(name, type) {
               fetched.push(`${type}:${name}`);
               return ':root { --primary-background-color: #ffffff; }';
            },
         },
      };

      const sm = new StylesManager();
      await sm.init();
      // User's saved 'Light' must beat OS dark preference
      assert.equal(sm.themeManager.currentTheme, 'Light');
      // Must fetch fresh CSS instead of reading stale `sliceTheme-Light` from localStorage
      assert.deepEqual(fetched, ['theme:Light']);
      assert.equal(store.get('sliceTheme-Light'), '/* STALE */', 'ThemeManager must not write CSS to localStorage');

      // Throwing localStorage must not crash saveThemeLocally or init
      globalThis.localStorage = {
         getItem() { throw new Error('SecurityError'); },
         setItem() { throw new Error('QuotaExceededError'); },
      };
      const sm2 = new StylesManager();
      await assert.doesNotReject(() => sm2.init());
      assert.equal(sm2.themeManager.currentTheme, 'Dark', 'falls back to OS browser theme when storage unavailable');
   } finally {
      globalThis.slice = originalSlice;
      globalThis.document = originalDocument;
      globalThis.window = originalWindow;
      globalThis.localStorage = originalLocalStorage;
      globalThis.getComputedStyle = originalGetComputedStyle;
   }
});

test('Slice._build rolls back registration when init() throws and does not mutate caller props', async () => {
   const originalSlice = globalThis.slice;
   const logger = createMockLogger();
   try {
      const controller = new Controller();
      const events = new EventManager();
      const instance = new Slice({
         paths: { components: { Service: { path: '/Components/Service', type: 'Service' } } },
      });
      instance.controller = controller;
      instance.events = events;
      instance.logger = logger;
      instance.debuggerConfig = { enabled: false };
      globalThis.slice = instance;

      let failNext = true;
      class FlakyService {
         constructor(props) { this.props = props; }
         async init() {
            events.subscribe('app:evt', () => {}, { component: this });
            if (failNext) throw new Error('init exploded');
         }
      }

      controller.componentCategories.set('FlakyService', 'Service');
      controller.classes.set('FlakyService', FlakyService);

      const callerProps = { sliceId: 'flaky-1', singleton: true, label: 'ok' };
      const first = await instance._build('FlakyService', callerProps);
      assert.equal(first, null);
      // Caller props must NOT have been mutated
      assert.equal(callerProps.sliceId, 'flaky-1');
      assert.equal(callerProps.singleton, true);
      // Failed component must NOT remain as a zombie in activeComponents or leak events
      assert.equal(controller.activeComponents.has('flaky-1'), false);
      assert.equal(events.hasSubscribers('app:evt'), false);

      // Retry with the same sliceId now succeeds cleanly!
      failNext = false;
      const second = await instance._build('FlakyService', callerProps);
      assert.ok(second instanceof FlakyService);
      assert.equal(controller.activeComponents.get('flaky-1'), second);

      // Building a Visual component in production when debuggerConfig.enabled is true
      // but `this.debugger` is undefined (dev-only gated) must NOT throw.
      instance.debuggerConfig = { enabled: true };
      instance.debugger = undefined;
      instance.paths.components.Visual = { path: '/Components/Visual', type: 'Visual' };
      class SafeVisual {
         constructor() {
            this.tagName = 'SLICE-SAFE-VISUAL';
            this.querySelectorAll = () => [];
         }
      }
      controller.componentCategories.set('SafeVisual', 'Visual');
      controller.classes.set('SafeVisual', SafeVisual);
      controller.templates.set('SafeVisual', {});
      controller.requestedStyles.add('SafeVisual');
      const visual = await instance._build('SafeVisual', { sliceId: 'safe-visual-1' });
      assert.ok(visual instanceof SafeVisual);
   } finally {
      globalThis.slice = originalSlice;
   }
});
