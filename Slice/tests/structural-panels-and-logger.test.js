import test from 'node:test';
import assert from 'node:assert/strict';

// Minimal DOM shims for importing custom-element panel classes in Node.
if (typeof globalThis.HTMLElement === 'undefined') {
   globalThis.HTMLElement = class HTMLElement {
      constructor() {
         this.innerHTML = '';
         this.dataset = {};
         this.style = {};
      }
      querySelector() { return null; }
      querySelectorAll() { return []; }
      addEventListener() {}
   };
}
if (typeof globalThis.customElements === 'undefined') {
   const defined = new Map();
   globalThis.customElements = {
      define(name, ctor) { defined.set(name, ctor); },
      get(name) { return defined.get(name); },
   };
}
if (typeof globalThis.alert === 'undefined') {
   globalThis.alert = () => {};
}

const { default: Logger } = await import('../Components/Structural/Logger/Logger.js');
const { default: EventManager } = await import('../Components/Structural/EventManager/EventManager.js');
const { default: ContextManager } = await import('../Components/Structural/ContextManager/ContextManager.js');

test('Logger accepts both showLogs.console.warning and warn without ANSI escape codes', () => {
   const origWarn = console.warn;
   const origError = console.error;
   const origInfo = console.info;
   const captured = { warn: [], error: [], info: [] };

   console.warn = (...args) => captured.warn.push(args);
   console.error = (...args) => captured.error.push(args);
   console.info = (...args) => captured.info.push(args);

   try {
      globalThis.slice = {
         loggerConfig: {
            enabled: true,
            showLogs: {
               console: { error: true, warning: true, info: true },
            },
         },
      };

      const logger = new Logger();
      logger.logWarning('Router', 'Missing fallback');
      logger.logError('App', 'Boom');
      logger.logInfo('App', 'Ready');

      assert.equal(captured.warn.length, 1);
      assert.equal(captured.warn[0].length, 1, 'must not append trailing null argument');
      assert.doesNotMatch(captured.warn[0][0], /\x1b\[/, 'must not emit ANSI escape sequences');
      assert.match(captured.warn[0][0], /\[Slice:WARN\].*Router.*Missing fallback/);

      assert.equal(captured.error.length, 1);
      assert.doesNotMatch(captured.error[0][0], /\x1b\[/);

      assert.equal(captured.info.length, 1);
      assert.doesNotMatch(captured.info[0][0], /\x1b\[/);

      // Also verify `warn: true` (legacy alias)
      globalThis.slice.loggerConfig.showLogs.console = { warn: true };
      const loggerAlias = new Logger();
      loggerAlias.logWarning('Alias', 'Still prints');
      assert.equal(captured.warn.length, 2);
   } finally {
      console.warn = origWarn;
      console.error = origError;
      console.info = origInfo;
   }
});

test('Logger caps stored logs at MAX_LOGS and clearLogs notifies listeners', () => {
   globalThis.slice = {
      loggerConfig: { enabled: true, showLogs: { console: {} } },
   };
   const logger = new Logger();
   let notified = 0;
   logger._logListeners.add(() => { notified++; });

   for (let i = 0; i < 1050; i++) {
      logger.logInfo('Stress', `msg-${i}`);
   }

   assert.equal(logger.logs.length, 1000);
   assert.equal(logger.logs[0].message, 'msg-50');
   assert.equal(logger.logs[999].message, 'msg-1049');

   const beforeClear = notified;
   logger.clearLogs();
   assert.equal(logger.logs.length, 0);
   assert.equal(notified, beforeClear + 1, 'clearLogs must notify subscribed log listeners');
});

test('EventManager pre-declares context:__destroyed and ContextManager emits it on destroy', () => {
   const events = new EventManager();
   events.register('app', { ready: { description: 'App ready' } });
   assert.equal(events.registry.has('context:__destroyed'), true);

   globalThis.slice = {
      logger: {
         info() {},
         warn() {},
         error() {},
         logError() {},
         logInfo() {},
         logWarning() {},
      },
      events,
   };

   const emitted = [];
   events.subscribe('context:__destroyed', (payload) => emitted.push(payload));

   const ctx = new ContextManager();
   ctx.create('session', { user: 'ada' });
   ctx.destroy('session');

   assert.deepEqual(emitted, [{ name: 'session' }]);
});

test('Debugger escapes HTML, avoids inline onclick, fixes boolean coercion, and never executes code on validateEditor', async () => {
   globalThis.slice = {
      debuggerConfig: { click: 'right' },
      logger: { logError() {}, logInfo() {}, logWarning() {} },
   };

   const { default: Debugger } = await import('../Components/Structural/Debugger/Debugger.js');
   const dbg = new Debugger();

   // 1. HTML escaping
   assert.equal(
      dbg.escapeHtml('<img src=x onerror="alert(1)">\'&'),
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;'
   );

   // 2. Boolean & number coercion
   assert.strictEqual(dbg.coerceStringValue('true'), true);
   assert.strictEqual(dbg.coerceStringValue('false'), false);
   assert.strictEqual(dbg.coerceStringValue('42'), 42);
   assert.strictEqual(dbg.coerceStringValue('0'), 0);
   assert.strictEqual(dbg.coerceStringValue('   '), '   ');
   assert.strictEqual(dbg.coerceStringValue('hello'), 'hello');

   // 3. createInputForType escapes JSON quotes and does not emit inline onclick
   const objHtml = dbg.createInputForType('config', { label: 'a"b<c>' }, 'object');
   assert.doesNotMatch(objHtml, /onclick=/i);
   assert.match(objHtml, /data-edit-prop="config"/);
   assert.match(objHtml, /data-edit-type="object"/);
   assert.match(objHtml, /value="\{&quot;label&quot;:&quot;a\\&quot;b&lt;c&gt;&quot;\}"/);

   // 4. validateEditor must NEVER execute arbitrary code on keystroke
   globalThis.__sliceDbgSideEffect = false;
   const saveBtn = { disabled: false };
   dbg.propertyEditor = { value: '(() => { globalThis.__sliceDbgSideEffect = true; return () => {}; })()' };
   dbg.currentEditingType = 'function';
   dbg.validationMessage = { textContent: '', style: {} };
   dbg.querySelector = (sel) => (sel === '#modal-save' ? saveBtn : null);

   const validMalicious = dbg.validateEditor();
   assert.equal(validMalicious, false);
   assert.equal(globalThis.__sliceDbgSideEffect, false, 'validateEditor executed user code!');
   assert.equal(saveBtn.disabled, true);

   // Valid function literal passes syntax validation without invoking the body
   dbg.propertyEditor.value = 'function(x) { globalThis.__sliceDbgSideEffect = true; return x + 1; }';
   const validFn = dbg.validateEditor();
   assert.equal(validFn, true);
   assert.equal(globalThis.__sliceDbgSideEffect, false);
   assert.equal(saveBtn.disabled, false);

   delete globalThis.__sliceDbgSideEffect;
});

test('EventManagerDebugger toggle delegates to open/close and calls startRecording/stopRecording', async () => {
   let recordingCalls = 0;
   let stopCalls = 0;
   let frontCalls = 0;

   globalThis.slice = {
      _bringDevPanelToFront() { frontCalls++; },
      events: {
         subscriptions: new Map(),
         emitCounts: new Map(),
         startRecording() { recordingCalls++; },
         stopRecording() { stopCalls++; },
      },
   };

   const { default: EventManagerDebugger } = await import(
      '../Components/Structural/EventManager/EventManagerDebugger.js'
   );

   const panel = new EventManagerDebugger();
   const classes = new Set();
   panel.container = {
      classList: {
         add(c) { classes.add(c); },
         remove(c) { classes.delete(c); },
      },
   };
   panel.list = {
      scrollTop: 0,
      innerHTML: '',
      textContent: '',
      querySelectorAll() { return []; },
   };
   panel.countLabel = { textContent: '' };

   panel.toggle();
   assert.equal(panel.isOpen, true);
   assert.equal(classes.has('active'), true);
   assert.equal(recordingCalls, 1);
   assert.equal(frontCalls, 1);

   panel.toggle();
   assert.equal(panel.isOpen, false);
   assert.equal(classes.has('active'), false);
   assert.equal(stopCalls, 1);
   assert.equal(panel._autoRefreshTimer, null);

   // Also verify disabled events stub without startRecording/stopRecording does not throw
   globalThis.slice.events = { subscriptions: new Map() };
   assert.doesNotThrow(() => {
      panel.toggle();
      panel.toggle();
   });
});
