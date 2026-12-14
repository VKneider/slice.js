
/**
 * Main Slice.js runtime.
 */
export default class Slice {
   /**
    * @param {Object} sliceConfig
    */
    constructor(sliceConfig, frameworkClasses = null) {
      this.frameworkClasses = frameworkClasses;
      const ControllerClass = frameworkClasses?.Controller;
      const StylesManagerClass = frameworkClasses?.StylesManager;

      this.controller = ControllerClass ? new ControllerClass() : null;
      this.stylesManager = StylesManagerClass ? new StylesManagerClass() : null;
      this.paths = sliceConfig.paths;
      this.themeConfig = sliceConfig.themeManager;
      this.stylesConfig = sliceConfig.stylesManager;
      this.loggerConfig = sliceConfig.logger;
      this.debuggerConfig = sliceConfig.debugger;
      this.loadingConfig = sliceConfig.loading;
      this.eventsConfig = sliceConfig.events;
   this.routerConfig = sliceConfig.router;
      this.translatorConfig = sliceConfig.translator;

      // Default to production until init() resolves the actual mode.
      // Safe to call isProduction() before init() completes.
      this._mode = 'production';
      this._publicEnv = {};

      // One translation entry point: `slice.t()` for text, `slice.t.ref()` for a prop
      // that must follow the locale, `slice.t.list()` for a list, `slice.t.content()` for a
      // content document. Bound here so all of them survive destructuring.
      this.t = this.t.bind(this);
      this.t.ref = (key, params) => (this.translator ? this.translator.ref(key, params) : String(key ?? ''));
      this.t.ref.list = (key, params) => (this.translator ? this.translator.refList(key, params) : String(key ?? ''));
      this.t.list = (key, params) => (this.translator ? this.translator.list(key, params) : []);
      this.t.content = (name) => (this.translator ? this.translator.content(name) : Promise.resolve(null));
      this.t.localized = (value) => (this.translator ? this.translator.localized(value) : value);

      // 📦 Bundle system is initialized automatically via import in index.js
   }

   /**
    * Dynamically import a module and return its default export.
    * @param {string} module
    * @returns {Promise<any>}
    */
   async getClass(module) {
      try {
         const { default: myClass } = await import(module);
         return await myClass;
      } catch (error) {
         this.logger.error('Slice', `Error loading class ${module}`, error);
         throw error;
      }
   }

   /**
    * Returns true when running in production mode.
    * Reliable after init() has completed.
    * @returns {boolean}
    */
   isProduction() {
      return this._mode === 'production';
   }

   setPublicEnv(envPayload = {}) {
      const normalized = {};

      for (const [key, value] of Object.entries(envPayload || {})) {
         if (!key.startsWith('SLICE_PUBLIC_')) continue;
         normalized[key] = String(value ?? '');
      }

      this._publicEnv = normalized;
   }

   getEnv(name, fallbackValue = undefined) {
      if (!name || typeof name !== 'string') {
         return fallbackValue;
      }

      if (Object.prototype.hasOwnProperty.call(this._publicEnv, name)) {
         return this._publicEnv[name];
      }

      return fallbackValue;
   }

   getPublicEnv() {
      return { ...this._publicEnv };
   }

   /**
    * Typed accessors over the public env, so callers stop re-parsing strings.
    *   slice.env.get('SLICE_PUBLIC_API_URL', '')
    *   slice.env.bool('SLICE_PUBLIC_AUTH_ENABLED')   // '1'|'true'|'yes'|'on' → true
    *   slice.env.int('SLICE_PUBLIC_TIMEOUT', 5000)
    *   slice.env.list('SLICE_PUBLIC_MODELS')         // 'a, b' → ['a','b']
    *   slice.env.has('X')  /  slice.env.all()
    * @returns {{ get: Function, has: Function, all: Function, bool: Function, int: Function, list: Function }}
    */
   get env() {
      const read = (name) =>
         Object.prototype.hasOwnProperty.call(this._publicEnv, name) ? this._publicEnv[name] : undefined;
      const present = (v) => v !== undefined && String(v).trim() !== '';

      return {
         get: (name, fallback = undefined) => this.getEnv(name, fallback),
         has: (name) => Object.prototype.hasOwnProperty.call(this._publicEnv, name),
         all: () => this.getPublicEnv(),
         bool: (name, fallback = false) => {
            const v = read(name);
            return present(v) ? ['1', 'true', 'yes', 'on'].includes(String(v).trim().toLowerCase()) : fallback;
         },
         int: (name, fallback = 0) => {
            const v = read(name);
            const n = parseInt(v, 10);
            return Number.isNaN(n) ? fallback : n;
         },
         list: (name, fallback = []) => {
            const v = read(name);
            if (!present(v)) return fallback;
            return String(v)
               .split(',')
               .map((s) => s.trim())
               .filter(Boolean);
         },
      };
   }

   /**
    * Get a component instance by sliceId.
    * @param {string} componentSliceId
    * @returns {HTMLElement|undefined}
    */
   getComponent(componentSliceId) {
      return this.controller.activeComponents.get(componentSliceId);
   }

   /**
    * Apply props to a component. The controller auto-detects build vs refresh:
    * during construction (not yet registered) it applies defaults + required
    * validation; once registered, it refreshes in place (no defaults, no required,
    * respects diff-guards). Same call works for both.
    * @param {HTMLElement} component
    * @param {Object} props
    * @returns {void}
    */
   setComponentProps(component, props) {
      return this.controller.setComponentProps(component, props);
   }

   /**
    * Whether `component` is still the live registered instance for its sliceId
    * (false after it has been destroyed, or replaced by a rebuild).
    * @param {HTMLElement} component
    * @returns {boolean}
    */
   isComponentAlive(component) {
      return !!component && this.controller.activeComponents.get(component.sliceId) === component;
   }

   /**
    * Build a component instance and run init.
    *
    * Pass `{ singleton: true }` to get-or-create one shared instance keyed by
    * `sliceId` (defaults to `componentName`). Concurrent singleton builds of the
    * same id share a single in-flight build, so they never race on a duplicate
    * sliceId. Singletons are only supported for Service components — for app-wide
    * UI build a Provider Service that manages the Visual (see ToastProvider /
    * ToolTipProvider), because a DOM node can only live in one place.
    *
    * Note: `props` only apply on the first (creating) call; later calls return
    * the existing instance and ignore them.
    *
    * @param {string} componentName
    * @param {Object} [props]
    * @param {boolean} [props.singleton] Reuse a single instance per sliceId.
    * @returns {Promise<HTMLElement|Object|null>}
    */
   async build(componentName, props = {}) {
      if (!props || props.singleton !== true) {
         return this._build(componentName, props);
      }

      const { singleton, ...rest } = props;
      const sliceId = rest.sliceId || componentName;

      // Singletons are allowed for any category whose *type* is 'Service' — not
      // only the built-in 'Service' category. Custom categories declared in
      // sliceConfig with `"type": "Service"` (e.g. AppServices) are services too.
      const category = this.controller.componentCategories.get(componentName);
      const categoryType = slice.paths?.components?.[category]?.type;
      if (categoryType !== 'Service') {
         this.logger.logError(
            'Slice',
            `singleton:true is only supported for Service-type components ('${componentName}' is in category '${category || 'unknown'}', type '${categoryType || 'unknown'}'). ` +
               `For app-wide UI build a Provider Service that manages the Visual (see ToastProvider/ToolTipProvider).`
         );
         return null;
      }

      return this.controller.getOrCreate(sliceId, () =>
         this._build(componentName, { ...rest, sliceId })
      );
   }

   /**
    * Internal build: load resources, construct, run init, register. Always
    * creates a new instance. Public `build` delegates here (and wraps it with
    * get-or-create when `singleton:true`).
    * @param {string} componentName
    * @param {Object} [props]
    * @returns {Promise<HTMLElement|Object|null>}
    */
   async _build(componentName, props = {}) {
      if (!componentName) {
         this.logger.error('Slice', 'Component name is required to build a component');
         return null;
      }

      if (typeof componentName !== 'string') {
         this.logger.error('Slice', 'Component name must be a string');
         return null;
      }

      // 📦 Try to load from bundles first
      const bundleName = this.controller.getBundleForComponent(componentName);
      if (bundleName && !this.controller.loadedBundles.has(bundleName)) {
         await this.controller.loadBundle(bundleName);
      }

      if (!this.controller.componentCategories.has(componentName) && !this.controller.classes.has(componentName)) {
         this.logger.error('Slice', `Component ${componentName} not found in components.js file`);
         return null;
      }

      let componentCategory = this.controller.componentCategories.get(componentName);
      if (!componentCategory && this.controller.classes.has(componentName)) {
         componentCategory = 'AppComponents';
      }

      // 📦 Check if component is already available from loaded bundles
      const isFromBundle = this.controller.isComponentFromBundle(componentName);

      if (componentCategory === 'Structural') {
         this.logger.error('Slice', `Component ${componentName} is a Structural component and cannot be built`);
         return null;
      }

      let isVisual = slice.paths.components[componentCategory]?.type === 'Visual';
      let modulePath = `${slice.paths.components[componentCategory].path}/${componentName}/${componentName}.js`;
      const isJsOnlyVisualComponent = isVisual && (componentName === 'MultiRoute' || componentName === 'Route');

      // Load template, class, and CSS concurrently if needed
      try {
         // 📦 Skip individual loading if component is available from bundles
          const loadTemplate =
             isFromBundle || !isVisual || isJsOnlyVisualComponent || this.controller.templates.has(componentName)
                ? Promise.resolve(null)
                : this.controller.fetchText(componentName, 'html', componentCategory);

         const loadClass =
            isFromBundle || this.controller.classes.has(componentName)
               ? Promise.resolve(null)
               : this.getClass(modulePath);

          const loadCSS =
             isFromBundle || !isVisual || isJsOnlyVisualComponent || this.controller.requestedStyles.has(componentName)
                ? Promise.resolve(null)
                : this.controller.fetchText(componentName, 'css', componentCategory);

         const [html, ComponentClass, css] = await Promise.all([loadTemplate, loadClass, loadCSS]);

         // 📦 If component is from bundle but not in cache, it should have been registered by registerBundle
         if (isFromBundle) {
            this.logger.logInfo('Slice', `📦 Using bundled component: ${componentName}`);
         }

         if (html || html === '') {
            const template = document.createElement('template');
            template.innerHTML = html;
            this.controller.templates.set(componentName, template);
            this.logger.logInfo('Slice', `Template ${componentName} loaded`);
         }

         if (ComponentClass) {
            this.controller.classes.set(componentName, ComponentClass);
            this.logger.logInfo('Slice', `Class ${componentName} loaded`);
         }

         if (css) {
            this.stylesManager.registerComponentStyles(componentName, css);
            this.logger.logInfo('Slice', `CSS ${componentName} loaded`);
         }
      } catch (error) {
         this.logger.logError('Slice', `Error loading resources for ${componentName}`, error);
         return null;
      }

      // Create instance
      let componentInstance = null;
      let registered = false;
      try {
         // Shallow-clone so stripping reserved build directives never mutates the caller's object.
         const buildProps = props && typeof props === 'object' ? { ...props } : {};
         let componentIds = {};
         if (buildProps.id) componentIds.id = buildProps.id;
         if (buildProps.sliceId) componentIds.sliceId = buildProps.sliceId;

         delete buildProps.id;
         delete buildProps.sliceId;
         // `singleton` is a build directive (handled in the public build()
         // wrapper). Strip it here too so it is consistently reserved and never
         // leaks into a component's props on the non-singleton path.
         delete buildProps.singleton;

         const ComponentClass = this.controller.classes.get(componentName);
         this.logger.logInfo(
            'Slice',
            `🔎 Build component: ${componentName} (classType: ${typeof ComponentClass}, isFunction: ${typeof ComponentClass === 'function'})`
         );
         componentInstance = new ComponentClass(buildProps);

         if (componentIds.id && isVisual) componentInstance.id = componentIds.id;
         if (componentIds.sliceId) componentInstance.sliceId = componentIds.sliceId;

         if (!this.controller.verifyComponentIds(componentInstance)) {
            this.logger.logError('Slice', `Error registering instance ${componentName} ${componentInstance.sliceId}`);
            return null;
         }

         // Register before init so the component is visible in activeComponents
         // during init(). This lets slice.router.navigate() work from inside
         // init() without the Router creating a duplicate instance (the Router
         // finds the existing component via getComponent). Calling update()
         // from init() is safe because installUpdate already wrapped it.
         this.controller.registerComponent(componentInstance);
         registered = true;

         if (componentInstance.init) await componentInstance.init();

         if (this.debuggerConfig?.enabled && isVisual && typeof this.debugger?.attachDebugMode === 'function') {
            this.debugger.attachDebugMode(componentInstance);
         }

         if (isVisual) {
            this.controller.registerComponentsRecursively(componentInstance);
         }

         this.logger.logInfo('Slice', `Instance ${componentInstance.sliceId} created`);
         return componentInstance;
      } catch (error) {
         if (registered && componentInstance?.sliceId) {
            const failedId = componentInstance.sliceId;
            try {
               if (isVisual) {
                  this.controller.destroyByContainer(componentInstance);
               }
               if (this.events) {
                  this.events.cleanupComponent(failedId);
               }
               this.translator?.forget?.(componentInstance);
               this.controller.childrenIndex.delete(failedId);
               if (componentInstance.parentComponent) {
                  this.controller.childrenIndex.get(componentInstance.parentComponent.sliceId)?.delete(failedId);
               }
               this.controller.activeComponents.delete(failedId);
               if (componentInstance.isConnected && typeof componentInstance.remove === 'function') {
                  componentInstance.remove();
               }
            } catch (cleanupError) {
               this.logger.logError('Slice', `Rollback cleanup failed for ${componentName}`, cleanupError);
            }
         }
         this.logger.logError('Slice', `Error creating instance ${componentName}`, error);
         return null;
      }
   }

   /**
    * Apply a theme by name.
    * @param {string} themeName
    * @returns {Promise<void>}
    */
   async setTheme(themeName) {
      await this.stylesManager.themeManager.applyTheme(themeName);
   }

   /**
    * Current theme name.
    * @returns {string|null}
    */
   get theme() {
      return this.stylesManager.themeManager.currentTheme;
   }

   /**
    * Translate a key with slice.translator (shortcut of `slice.translator.t`).
    * Returns the key itself when the translator is off or the key is missing.
    * @param {string} key
    * @param {Object} [params]
    * @returns {string}
    */
   t(key, params) {
      return this.translator ? this.translator.t(key, params) : String(key ?? '');
   }

   /**
    * The active locale (shortcut of `slice.translator.locale`).
    * @returns {string}
    */
   get locale() {
      if (this.translator?.locale) return this.translator.locale;
      return typeof document !== 'undefined' ? document.documentElement.lang || '' : '';
   }

   /**
    * The app path the router is showing, without locale or query: `/pricing`.
    * Falls back to the browser path before the router exists. Components use this
    * instead of `window.location.pathname`.
    * @returns {string}
    */
   get path() {
      const path = this.router?.path;
      if (typeof path === 'string' && path) return path;
      return typeof window !== 'undefined' ? window.location.pathname : '/';
   }

   /**
    * The URL to render in an `<a href>` for an app path: `/pricing` → `/en/pricing` when
    * the locale is in the URL, unchanged otherwise.
    * @param {string} path
    * @param {{ locale?: string }} [options]
    * @returns {string}
    */
   href(path, options) {
      const value = path == null ? '' : String(path);
      return typeof this.router?.href === 'function' ? this.router.href(value, options) : value;
   }

   /**
    * Attach HTML template to a component instance.
    * @param {HTMLElement} componentInstance
    * @returns {void}
    */
   attachTemplate(componentInstance) {
      this.controller.loadTemplateToComponent(componentInstance);
   }
}

/**
 * `/en/pricing` → `/pricing` when `translator.routing` is on and `en` is a configured locale.
 * @param {string} pathname
 * @param {Object} [translatorConfig]
 * @returns {string}
 */
function stripLocalePrefix(pathname, translatorConfig) {
   const localePrefix = translatorConfig?.localePrefix;
   if (!translatorConfig?.enabled || (localePrefix !== 'always' && localePrefix !== 'except-default')) return pathname;
   const locales = [
      translatorConfig.defaultLocale,
      ...(translatorConfig.locales || []),
      translatorConfig.fallbackLocale
   ]
      .filter((locale) => typeof locale === 'string')
      .map((locale) => locale.toLowerCase());
   const match = /^\/([^/]+)(\/.*)?$/.exec(pathname);
   return match && locales.includes(match[1].toLowerCase()) ? match[2] || '/' : pathname;
}

async function loadConfig() {
   try {
      const response = await fetch('/sliceConfig.json');
      if (!response.ok) throw new Error('Error loading sliceConfig.json');
      const json = await response.json();
      return json;
   } catch (error) {
      console.error('Error loading config file:', error);
      return null;
   }
}

// The build emits /slice-env.generated.js (an ESM shim over the shared JSON).
// Import it directly: no endpoint, no extra JSON-module assumption. Development
// and older builds fall back to the /slice-env.json endpoint.
async function loadPublicEnv() {
   try {
      const mod = await import('/slice-env.generated.js');
      return mod.default ?? null;
   } catch {
      try {
         const response = await fetch('/slice-env.json', { cache: 'no-store' });
         return response.ok ? await response.json() : null;
      } catch {
         return null;
      }
   }
}

async function init() {
   // 1. Load sliceConfig and public env in parallel — both are independent.
   // Knowing envMode === 'development' upfront lets us skip fetching
   // /bundles/bundle.config.json in dev mode (avoiding wasted requests and
   // noisy browser console errors).
   const [sliceConfig, envResult] = await Promise.all([
      loadConfig(),
      loadPublicEnv()
   ]);
   if (!sliceConfig) {
      console.error('%c\u26A0\uFE0F Error loading Slice configuration', 'color: red; font-size: 20px;');
      alert('Error loading Slice configuration');
      throw new Error('Slice initialization failed: unable to load sliceConfig.json');
   }

   let frameworkClasses = null;
   const envMode = envResult?.mode ?? null;

   // 2. Only fetch bundle.config.json when not explicitly in development mode.
   // Also guard against SPA HTML fallbacks returning 200 text/html so missing
   // bundle manifests never trigger a spurious SyntaxError in the console.
   let bundleConfigJson = null;
   if (envMode !== 'development') {
      bundleConfigJson = await fetch('/bundles/bundle.config.json', { cache: 'no-store' })
         .then((r) => {
            if (!r.ok) return null;
            const contentType = r.headers?.get?.('content-type') || '';
            if (contentType && !contentType.includes('json')) return null;
            return r.json();
         })
         .catch((error) => {
            console.error('[Slice.js] Error fetching bundle.config.json:', error);
            return null;
         });
   }

   // 3. Determine canonical mode: env endpoint takes precedence, then bundle config
   let resolvedMode;
   if (envMode) {
      resolvedMode = envMode;
   } else if (bundleConfigJson?.production) {
      resolvedMode = 'production';
   } else {
      resolvedMode = 'development';
   }

      // 4. Load framework classes.
     // In production the bundler generates slice-bundle.framework.js which
     // sets window.SLICE_FRAMEWORK_CLASSES. In dev mode always use individual
     // imports so the live /Slice/ source is served directly without bundles.
     if (resolvedMode === 'production' && bundleConfigJson?.bundles?.framework?.file) {
       try {
         await import(`/bundles/${bundleConfigJson.bundles.framework.file}`);
         if (window.SLICE_FRAMEWORK_CLASSES) {
           frameworkClasses = window.SLICE_FRAMEWORK_CLASSES;
         }
        } catch (e) {
          console.error('[Slice.js] framework bundle import failed, falling through to individual imports:', e);
        }
     }

     if (!frameworkClasses) {
       try {
         const imports = await Promise.all([
           import('./Components/Structural/Controller/Controller.js'),
           import('./Components/Structural/StylesManager/StylesManager.js')
         ]);
         frameworkClasses = {
           Controller: imports[0].default,
           StylesManager: imports[1].default
         };
        } catch (e) {
          console.error('[Slice.js] individual imports fallback failed:', e);
          throw e;
        }
     }

     // 5. Create Slice instance and set resolved mode
     window.slice = new Slice(sliceConfig, frameworkClasses);
     window.slice._mode = resolvedMode;
     window.slice.setPublicEnv(envResult?.env || {});

   slice.paths.structuralComponentFolderPath = '/Slice/Components/Structural';

   // Logger must be available before bundle loading — Controller internally calls
   // slice.logger.* methods during loadBundle/registerBundle.
   if (sliceConfig.logger.enabled) {
      const LoggerModule = window.slice.frameworkClasses?.Logger
        || await window.slice.getClass(`${slice.paths.structuralComponentFolderPath}/Logger/Logger.js`);
      window.slice.logger = new LoggerModule();
   } else {
      const noop = () => {};
      window.slice.logger = {
         error: noop, warn: noop, info: noop, debug: noop,
         logError: noop, logWarning: noop, logInfo: noop,
      };
   }

      const createBundlingInitError = (step, error) => {
         const detail = error instanceof Error ? error.message : String(error);
         return new Error(`Bundling V2 initialization failed (${step}): ${detail}`, { cause: error });
      };

      // Initialize bundles before building components.
      // Only in production — dev mode loads each component individually from source.
      // bundleConfigJson was already fetched above (step 2); reuse it.
      if (resolvedMode === 'production' && bundleConfigJson) {
         window.slice.controller.bundleConfig = bundleConfigJson;
      }

      if (resolvedMode === 'production' && window.slice.controller.bundleConfig) {
         const config = window.slice.controller.bundleConfig;
         if (!window.__SLICE_SHARED_DEPS__ || typeof window.__SLICE_SHARED_DEPS__ !== 'object') {
            window.__SLICE_SHARED_DEPS__ = {};
         }
         const criticalFile = config?.bundles?.critical?.file;
         if (criticalFile) {
            try {
               await window.slice.controller.loadBundle('critical');
            } catch (error) {
               throw createBundlingInitError(`critical bundle "${criticalFile}"`, error);
            }
         }

         const routeBundles = config?.routeBundles || {};
         // Route bundles are keyed by app path: drop a locale prefix (`/en/pricing`) when
         // the translator puts the locale in the URL. (The translator is not created yet.)
         const initialPath = stripLocalePrefix(window.location.pathname || '/', sliceConfig.translator);
         const bundlesForRoute = routeBundles[initialPath] || [];

         const loadRouteBundles = async () => {
            for (const bundleName of bundlesForRoute) {
               if (bundleName === 'critical') continue;
               const bundleInfo = config?.bundles?.routes?.[bundleName];
               if (!bundleInfo?.file) continue;
               await window.slice.controller.loadBundle(bundleName);
            }
         };

         const preloadRouteBundles = () => {
            loadRouteBundles().catch((error) => {
               window.slice?.logger?.error('Slice', `Idle route preload failed for "${initialPath}"`, error);
            });
         };

         const safePreload = () => {
            try {
               preloadRouteBundles();
            } catch (error) {
               window.slice?.logger?.error('Slice', 'Error in route preload callback', error);
            }
         };

         if (typeof requestIdleCallback === 'function') {
            requestIdleCallback(() => safePreload());
         } else {
            setTimeout(() => safePreload(), 0);
         }
      }

   // Translator: created once the logger and the critical bundle are in, so its dictionaries
   // download while the rest of the runtime starts. Always present (with `enabled: false` it loads nothing
   // and `slice.t()` returns the key), so translated code runs in any app.
   const TranslatorModule = window.slice.frameworkClasses?.Translator
      || await window.slice.getClass(`${slice.paths.structuralComponentFolderPath}/Translator/Translator.js`);
   window.slice.translator = new TranslatorModule(sliceConfig.translator);
   const translatorReady = window.slice.translator.init();

    // ContextManager delivers setState → watch through EventManager, so context
    // reactivity requires events. We don't auto-enable events (in a production
    // build EventManager is only bundled when events.enabled was true, so it may
    // not have shipped) nor throw (a boot-time throw would take down the whole
    // app, inconsistent with how "EventManager disabled" is handled below). Log a
    // loud error and continue; `slice build` hard-fails on this same misconfig so
    // a broken bundle never ships.
    if (sliceConfig.context?.enabled && !sliceConfig.events?.enabled) {
       window.slice.logger.logError(
          'Slice',
          'context.enabled requires events.enabled — ContextManager reactivity (setState → watch/bind) is delivered through EventManager. With events disabled, watchers will not fire. Set "events": { "enabled": true } in sliceConfig.json.'
       );
    }

    if (sliceConfig.events?.enabled) {
       const EventManagerModule = window.slice.frameworkClasses?.EventManager
          || await window.slice.getClass(`${slice.paths.structuralComponentFolderPath}/EventManager/EventManager.js`);
      window.slice.events = new EventManagerModule();
      if (typeof window.slice.events.init === 'function') {
         await window.slice.events.init();
      }
   } else {
      window.slice.events = {
         subscribe: () => null,
         subscribeOnce: () => null,
         unsubscribe: () => false,
         emit: () => {},
         register: () => window.slice.events,
         loadGraph: () => window.slice.events,
         isDeclared: () => false,
         startRecording: () => {},
         stopRecording: () => {},
         bind: () => ({
            subscribe: () => null,
            subscribeOnce: () => null,
            emit: () => {},
            register: () => window.slice.events,
         }),
         cleanupComponent: () => 0,
         hasSubscribers: () => false,
         subscriberCount: () => 0,
         clear: () => {},
      };
      window.slice.logger.logError('Slice', 'EventManager disabled');
   }

    if (sliceConfig.context?.enabled) {
       const ContextManagerModule = window.slice.frameworkClasses?.ContextManager
          || await window.slice.getClass(`${slice.paths.structuralComponentFolderPath}/ContextManager/ContextManager.js`);
      window.slice.context = new ContextManagerModule();
      if (typeof window.slice.context.init === 'function') {
         await window.slice.context.init();
      }
   } else {
      window.slice.context = {
         create: () => false,
         getState: () => null,
         setState: () => {},
         patch: () => {},
         watch: () => null,
         has: () => false,
         destroy: () => false,
         list: () => [],
      };
      window.slice.logger.logError('Slice', 'ContextManager disabled');
   }

   // Shared z-index focus manager for dev instrument panels (above Toast/Loading).
   let devPanelZIndex = 2147483500;
   window.slice._bringDevPanelToFront = (element) => {
      if (!element || !element.style) return;
      devPanelZIndex += 1;
      element.style.zIndex = String(devPanelZIndex);
   };

   // Dev-only Structural UI panels: initialized AFTER events/context/translator exist,
   // and never mounted in production mode.
   const isDev = !window.slice.isProduction();

   if (isDev && sliceConfig.debugger?.enabled) {
      const DebuggerModule = window.slice.frameworkClasses?.Debugger
         || await window.slice.getClass(`${slice.paths.structuralComponentFolderPath}/Debugger/Debugger.js`);
      window.slice.debugger = new DebuggerModule();
      await window.slice.debugger.enableDebugMode();
      document.body.appendChild(window.slice.debugger);
   }

   if (isDev && sliceConfig.events?.ui?.enabled) {
      const EventsDebuggerModule = window.slice.frameworkClasses?.EventManagerDebugger
         || await window.slice.getClass(`${slice.paths.structuralComponentFolderPath}/EventManager/EventManagerDebugger.js`);
      window.slice.eventsDebugger = new EventsDebuggerModule();
      await window.slice.eventsDebugger.init();
      document.body.appendChild(window.slice.eventsDebugger);
   }

   if (isDev && sliceConfig.context?.ui?.enabled) {
      const ContextDebuggerModule = window.slice.frameworkClasses?.ContextManagerDebugger
         || await window.slice.getClass(`${slice.paths.structuralComponentFolderPath}/ContextManager/ContextManagerDebugger.js`);
      window.slice.contextDebugger = new ContextDebuggerModule();
      await window.slice.contextDebugger.init();
      document.body.appendChild(window.slice.contextDebugger);
   }

   if (isDev && sliceConfig.translator?.ui?.enabled) {
      const TranslatorDebuggerModule = window.slice.frameworkClasses?.TranslatorDebugger
         || await window.slice.getClass(`${slice.paths.structuralComponentFolderPath}/Translator/TranslatorDebugger.js`);
      window.slice.translatorDebugger = new TranslatorDebuggerModule();
      await window.slice.translatorDebugger.init();
      document.body.appendChild(window.slice.translatorDebugger);
   }

   if (isDev && sliceConfig.debugger?.leakInspector?.enabled) {
      const LeakInspectorModule = window.slice.frameworkClasses?.LeakInspector
         || await window.slice.getClass(`${slice.paths.structuralComponentFolderPath}/LeakInspector/LeakInspector.js`);
      window.slice.leakInspector = new LeakInspectorModule();
      await window.slice.leakInspector.init();
      document.body.appendChild(window.slice.leakInspector);
   }

   if (isDev && sliceConfig.logger?.ui?.enabled) {
      const LogViewerModule = window.slice.frameworkClasses?.LogViewer
         || await window.slice.getClass(`${slice.paths.structuralComponentFolderPath}/Logger/LogViewer/LogViewer.js`);
      const logViewer = new LogViewerModule();
      window.slice.logViewer = logViewer;
      await logViewer.init();
      logViewer.style.display = 'none';
      document.body.appendChild(logViewer);
   }

   if (sliceConfig.loading?.enabled) {
      const loading = await window.slice.build('Loading', {});
      window.slice.loading = loading;
      if (loading) {
         // App-level route overlay sits detached between transitions; mark cached so LeakInspector never flags it.
         loading.__sliceCached = true;
      }
      if (typeof loading?.start === 'function') {
         loading.start();
      }
   }

   const stylesInitPromise = window.slice.stylesManager.init();
   const routesModulePromise = import(slice.paths.routesFile);

   if (isDev && (sliceConfig.events?.ui?.shortcut || sliceConfig.context?.ui?.shortcut || sliceConfig.translator?.ui?.shortcut || sliceConfig.logger?.ui?.shortcut || sliceConfig.debugger?.leakInspector?.shortcut)) {
      const normalize = (value) => {
         if (typeof value !== 'string') return '';
         const order = ['ctrl', 'alt', 'shift', 'meta'];
         const parts = value.toLowerCase().split('+').map((part) => part.trim()).filter(Boolean);
         const modifiers = parts
            .filter((part) => order.includes(part))
            .sort((a, b) => order.indexOf(a) - order.indexOf(b));
         const key = parts.find((part) => !order.includes(part)) || '';
         return [...modifiers, key].filter(Boolean).join('+');
      };
      const toKey = (event) => {
         const parts = [];
         if (event.ctrlKey) parts.push('ctrl');
         if (event.altKey) parts.push('alt');
         if (event.shiftKey) parts.push('shift');
         if (event.metaKey) parts.push('meta');
         let key = '';
         // On macOS / non-Latin keyboards, Alt+Shift+Letter alters event.key; fall back to physical KeyX/DigitN code.
         if (event.code && /^Key[A-Z]$/.test(event.code)) {
            key = event.code.slice(3).toLowerCase();
         } else if (event.code && /^Digit[0-9]$/.test(event.code)) {
            key = event.code.slice(5);
         } else {
            key = event.key?.toLowerCase() || '';
         }
         if (key && !['control', 'shift', 'alt', 'meta'].includes(key)) {
            parts.push(key);
         }
         return parts.join('+');
      };

      const handlers = {};
      const register = (shortcut, fn, label) => {
         const combo = normalize(shortcut);
         if (!combo) return;
         if (handlers[combo]) {
            console.warn(`[slice] The ${label} debugger shortcut "${combo}" is already used; the first one wins.`);
            return;
         }
         handlers[combo] = fn;
      };
      if (sliceConfig.events?.ui?.enabled) register(sliceConfig.events.ui.shortcut, () => window.slice.eventsDebugger?.toggle?.(), 'events');
      if (sliceConfig.context?.ui?.enabled) register(sliceConfig.context.ui.shortcut, () => window.slice.contextDebugger?.toggle?.(), 'context');
      if (sliceConfig.translator?.ui?.enabled) register(sliceConfig.translator.ui.shortcut, () => window.slice.translatorDebugger?.toggle?.(), 'translator');
      if (sliceConfig.logger?.ui?.enabled) register(sliceConfig.logger.ui.shortcut, () => window.slice.logViewer?.toggle?.(), 'logger');
      if (sliceConfig.debugger?.leakInspector?.enabled) register(sliceConfig.debugger.leakInspector.shortcut, () => window.slice.leakInspector?.toggle?.(), 'leak inspector');

      document.addEventListener('keydown', (event) => {
         if (event.repeat) return;
         const target = event.target;
         if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return;
         const key = toKey(event);
         if (!key || !handlers[key]) return;
         event.preventDefault();
         handlers[key]();
      });
   }

   // The first route renders with its dictionaries loaded (no keys on the first paint).
   const [, routesModule] = await Promise.all([stylesInitPromise, routesModulePromise, translatorReady]);
   if (window.slice.translatorDebugger?.isOpen) {
      window.slice.translatorDebugger.render();
   }
   const routes = routesModule.default;
    const RouterModule = window.slice.frameworkClasses?.Router
       || await window.slice.getClass(`${slice.paths.structuralComponentFolderPath}/Router/Router.js`);
    window.slice.router = new RouterModule(routes);
   await window.slice.router.init();
}

// Booting requires a DOM. Under node — where this module is imported for the
// Slice class alone (see Slice/tests) — there is nothing to initialize, so skip
// it rather than starting an init() that can only fail.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
   // Exposed so callers that cannot rely on module import order — test
   // harnesses, embedders, anything loaded via a plain <script> — have a real
   // readiness signal. It settles exactly when init() does. Note that
   // `window.slice` and `slice.build` exist well before init() finishes, so
   // checking for those is NOT a readiness test; await this (or check
   // `slice.router`) instead.
   window.__SLICE_READY__ = init();

   try {
      await window.__SLICE_READY__;
      if (window.slice) window.slice.initError = null;
   } catch (initError) {
      // Deliberately not swallowed. A half-initialized runtime (no
      // slice.router, no registered components) makes every downstream call
      // fail with its own unrelated-looking TypeError — "Cannot read
      // properties of undefined (reading 'afterEach')", "appendChild:
      // parameter 1 is not of type 'Node'" — each of which hides this, the
      // actual cause. Record it, then rethrow so that importing this module
      // fails loudly and on the real error.
      if (window.slice) window.slice.initError = initError;
      console.error('[Slice.js] Initialization failed:', initError);
      throw initError;
   }
}
