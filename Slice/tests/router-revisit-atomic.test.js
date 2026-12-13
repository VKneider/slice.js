import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Router from '../Components/Structural/Router/Router.js';
import EventManager from '../Components/Structural/EventManager/EventManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

function createTargetElement(initialChild = null) {
   const ops = [];
   const children = initialChild ? [initialChild] : [];
   let innerHtmlValue = '';

   return {
      ops,
      children,
      get innerHTML() {
         return innerHtmlValue;
      },
      set innerHTML(val) {
         innerHtmlValue = val;
         ops.push({ op: 'innerHTML', val });
         if (val === '') children.length = 0;
      },
      appendChild(node) {
         ops.push({ op: 'appendChild', node });
         children.push(node);
         return node;
      },
      replaceChildren(...nodes) {
         ops.push({ op: 'replaceChildren', nodes });
         children.length = 0;
         children.push(...nodes);
      },
   };
}

test('handleRoute keeps #app non-empty during async cached revisit update and swaps atomically with replaceChildren', async () => {
   const originalSlice = globalThis.slice;
   const originalDocument = globalThis.document;

   const previousView = { name: 'PreviousView' };
   const targetElement = createTargetElement(previousView);
   let childrenDuringUpdate = null;

   const cachedComponent = {
      name: 'UserView',
      props: { params: { id: '1' }, sliceId: 'route-UserView' },
      async update() {
         childrenDuringUpdate = [...targetElement.children];
         await Promise.resolve();
      },
   };

   try {
      globalThis.document = {
         querySelector(selector) {
            return selector === '#app' ? targetElement : null;
         },
      };

      globalThis.slice = {
         routerConfig: { updateTitles: false },
         controller: {
            getComponent(id) {
               return id === 'route-UserView' ? cachedComponent : null;
            },
         },
         router: { activeRoute: null },
         logger: { logError() {}, logWarning() {} },
      };

      const router = new Router([]);
      router.renderRoutesInComponent = async () => false;

      await router.handleRoute({ path: '/user/${id}', component: 'UserView' }, { id: '42' });

      assert.deepEqual(childrenDuringUpdate, [previousView], '#app must keep the previous view mounted while update() awaits');
      assert.equal(targetElement.ops.some((entry) => entry.op === 'innerHTML'), false, 'must not blank #app via innerHTML = ""');
      assert.equal(targetElement.ops.length, 1);
      assert.equal(targetElement.ops[0].op, 'replaceChildren');
      assert.deepEqual(targetElement.children, [cachedComponent]);
      assert.deepEqual(cachedComponent.props.params, { id: '42' });
      assert.equal(cachedComponent.props.id, '42');
   } finally {
      globalThis.slice = originalSlice;
      globalThis.document = originalDocument;
   }
});

test('handleRoute refreshes Pattern A components declaring static props.params via slice.setComponentProps and skips undeclared ones', async () => {
   const originalSlice = globalThis.slice;
   const originalDocument = globalThis.document;

   class PatternARoute {
      static props = { params: { type: 'object', default: {} } };
      constructor() {
         this.receivedParams = [];
      }
      set params(value) {
         this.receivedParams.push(value);
      }
      async update() {}
   }

   class PlainRoute {
      static props = { title: { type: 'string', default: '' } };
      async update() {}
   }

   const patternA = new PatternARoute();
   const plain = new PlainRoute();
   const targetElement = createTargetElement(patternA);
   const setPropsCalls = [];

   try {
      globalThis.document = {
         querySelector(selector) {
            return selector === '#app' ? targetElement : null;
         },
      };

      globalThis.slice = {
         routerConfig: { updateTitles: false },
         setComponentProps(component, props) {
            setPropsCalls.push({ component, props });
            if ('params' in props) component.params = props.params;
         },
         controller: {
            getComponent(id) {
               if (id === 'route-PatternARoute') return patternA;
               if (id === 'route-PlainRoute') return plain;
               return null;
            },
         },
         router: { activeRoute: null },
         logger: { logError() {}, logWarning() {} },
      };

      const router = new Router([]);
      router.renderRoutesInComponent = async () => false;

      // Same-component revisit: already sole child of #app -> skips redundant DOM swap
      await router.handleRoute({ path: '/doc/${slug}', component: 'PatternARoute' }, { slug: 'intro' });
      assert.deepEqual(patternA.receivedParams, [{ slug: 'intro' }]);
      assert.equal(targetElement.ops.length, 0, 'should skip redundant replaceChildren when component is already the sole child');

      // Component without static props.params should not trigger setComponentProps
      await router.handleRoute({ path: '/plain/${id}', component: 'PlainRoute' }, { id: '7' });
      assert.equal(setPropsCalls.length, 1);
      assert.equal(setPropsCalls[0].component, patternA);
      assert.deepEqual(targetElement.children, [plain]);
   } finally {
      globalThis.slice = originalSlice;
      globalThis.document = originalDocument;
   }
});

test('handleRoute uses atomic replaceChildren on first mount', async () => {
   const originalSlice = globalThis.slice;
   const originalDocument = globalThis.document;

   const builtComponent = { name: 'FreshRoute' };
   const targetElement = createTargetElement({ name: 'OldRoute' });

   try {
      globalThis.document = {
         querySelector(selector) {
            return selector === '#app' ? targetElement : null;
         },
      };

      globalThis.slice = {
         routerConfig: { updateTitles: false },
         controller: { getComponent: () => null },
         build: async () => builtComponent,
         router: { activeRoute: null },
         logger: { logError() {}, logWarning() {} },
      };

      const router = new Router([]);
      router.renderRoutesInComponent = async () => false;

      await router.handleRoute({ path: '/fresh', component: 'FreshRoute' }, {});

      assert.equal(targetElement.ops.length, 1);
      assert.equal(targetElement.ops[0].op, 'replaceChildren');
      assert.deepEqual(targetElement.children, [builtComponent]);
   } finally {
      globalThis.slice = originalSlice;
      globalThis.document = originalDocument;
   }
});

test('_performNavigation emits router:beforeChange before onRouteChange and router:change after, and EventManager declares it', async () => {
   const originalSlice = globalThis.slice;
   const timeline = [];

   const em = new EventManager();
   em.register({ 'app:ready': { payload: null } });
   assert.equal(em.isDeclared('router:beforeChange'), true, 'router:beforeChange must be pre-declared in EventManager');

   try {
      globalThis.slice = {
         eventsConfig: { enabled: true },
         events: {
            emit(name, payload) {
               timeline.push({ event: name, to: payload.to.path, from: payload.from.path });
            },
         },
         logger: { logError() {}, logWarning() {} },
      };

      const router = new Router([]);
      router.onRouteChange = async () => {
         timeline.push({ step: 'onRouteChange' });
      };
      router._executeAfterEachGuard = () => {
         timeline.push({ step: 'afterEach' });
      };

      await router._performNavigation({ path: '/board/1' }, { path: '/home' });

      assert.deepEqual(timeline, [
         { event: 'router:beforeChange', to: '/board/1', from: '/home' },
         { step: 'onRouteChange' },
         { step: 'afterEach' },
         { event: 'router:change', to: '/board/1', from: '/home' },
      ]);
   } finally {
      globalThis.slice = originalSlice;
   }
});

test('starter src/sliceConfig.json ships non-flashing loading defaults', () => {
   const configPath = path.join(repoRoot, 'src', 'sliceConfig.json');
   const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
   assert.equal(config.loading?.enabled, true);
   assert.equal(config.loading?.delayMs, 150);
   assert.equal(config.loading?.minVisibleMs, 300);
});
