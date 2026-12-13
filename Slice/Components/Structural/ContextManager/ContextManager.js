/**
 * ContextManager - Sistema de contextos compartidos para Slice.js
 * Ubicación: /Slice/Components/Structural/ContextManager/ContextManager.js
 *
 * Características:
 * - Estado compartido entre componentes
 * - Usa EventManager internamente para notificaciones
 * - Selectores para observar campos específicos
 * - Auto-limpieza cuando componentes se destruyen
 * - Persistencia opcional en localStorage
 */
/**
 * @typedef {Object} ContextOptions
 * @property {boolean} [persist]
 * @property {string} [storageKey]
 */

export default class ContextManager {
   constructor() {
      // Map<contextName, { state, options }>
      this.contexts = new Map();
   }

   init() {
      return true;
   }

   // ============================================
   // CREAR CONTEXTO
   // ============================================

   /**
    * Crear un nuevo contexto
    * @param {string} name - Nombre unico del contexto
    * @param {Object} [initialState] - Estado inicial
    * @param {ContextOptions} [options] - Opciones: { persist, storageKey }
    * @returns {boolean}
    *
    * @example
    * slice.context.create('auth', {
    *    isLoggedIn: false,
    *    user: null
    * });
    *
    * // Con persistencia en localStorage
    * slice.context.create('preferences', {
    *    theme: 'light',
    *    language: 'es'
    * }, { persist: true });
    */
   create(name, initialState = {}, options = {}) {
      if (this.contexts.has(name)) {
         slice.logger.logWarning('ContextManager', `El contexto "${name}" ya existe`);
         return false;
      }

      // Cargar estado persistido si existe
      let state = initialState;
      if (options.persist) {
         const storageKey = options.storageKey || `slice_context_${name}`;
         const persisted = this._loadFromStorage(storageKey);
         if (persisted !== null) {
            state = persisted;
         }
      }

      this.contexts.set(name, {
         state,
         options: {
            persist: options.persist || false,
            storageKey: options.storageKey || `slice_context_${name}`,
         },
      });

      slice.events.emit('context:__created', { name, state });

      slice.logger.logInfo('ContextManager', `Contexto "${name}" creado`);

      return true;
   }

   // ============================================
   // LEER ESTADO
   // ============================================

   /**
    * Obtener el estado actual de un contexto
    * @param {string} name - Nombre del contexto
    * @returns {any|null} Estado actual o null si no existe
    *
    * @example
    * const auth = slice.context.getState('auth');
    * console.log(auth.user.name);
    */
   getState(name) {
      if (!this.contexts.has(name)) {
         slice.logger.logError('ContextManager', `El contexto "${name}" no existe`);
         return null;
      }

      return this.contexts.get(name).state;
   }

   // ============================================
   // ACTUALIZAR ESTADO
   // ============================================

   /**
    * Actualizar el estado de un contexto
    * @param {string} name - Nombre del contexto
    * @param {Object|Function} updater - Nuevo estado o funcion (prevState) => newState
    * @returns {void}
    *
    * @example
    * // Reemplazar con objeto
    * slice.context.setState('auth', {
    *    isLoggedIn: true,
    *    user: { name: 'Juan' }
    * });
    *
    * // Usar funcion para acceder al estado anterior
    * slice.context.setState('cart', (prev) => ({
    *    ...prev,
    *    items: [...prev.items, nuevoProducto],
    *    total: prev.total + nuevoProducto.price
    * }));
    */
   setState(name, updater) {
      if (!this.contexts.has(name)) {
         slice.logger.logError('ContextManager', `El contexto "${name}" no existe`);
         return;
      }

      const context = this.contexts.get(name);
      const prevState = context.state;

      // Calcular nuevo estado
      let newState;
      if (typeof updater === 'function') {
         newState = updater(prevState);
      } else {
         newState = updater;
      }

      // Guardar nuevo estado
      context.state = newState;

      // Persistir si está habilitado
      if (context.options.persist) {
         this._saveToStorage(name, newState, context.options.storageKey);
      }

      // Emitir evento para notificar a los watchers
      slice.events.emit(`context:${name}`, newState, prevState);

      slice.logger.logInfo('ContextManager', `Contexto "${name}" actualizado`);
   }

   /**
    * Merge a partial object into the context's state (first-level merge).
    * `setState` REPLACES the whole state; `patch` keeps the existing fields and
    * overrides only the keys you pass — the common "update one field" case.
    * @param {string} name - Nombre del contexto
    * @param {Object} partial - Campos a fusionar sobre el estado actual
    * @returns {void}
    *
    * @example
    * slice.context.patch('cart', { discount: 0.1 });   // items/total se conservan
    */
   patch(name, partial) {
      if (!this.contexts.has(name)) {
         slice.logger.logError('ContextManager', `El contexto "${name}" no existe`);
         return;
      }
      if (!partial || typeof partial !== 'object' || Array.isArray(partial)) {
         slice.logger.logError('ContextManager', `patch("${name}") requiere un objeto parcial`);
         return;
      }
      return this.setState(name, (prev) => ({ ...prev, ...partial }));
   }

   /**
    * Return a handle bound to a single context so you call its methods without
    * repeating the name on every call.
    * @param {string} name - Nombre del contexto
    * @returns {{ get: Function, set: Function, patch: Function, watch: Function, bind: Function, has: Function, destroy: Function }}
    *
    * @example
    * const cart = slice.context.use('cart');
    * cart.get();                         // estado actual
    * cart.patch({ discount: 0.1 });      // merge (conserva el resto)
    * cart.watch(this, (s) => this.render(s));
    * // watch + render inicial en una línea:
    * cart.bind(this, (count) => { this.$badge.textContent = count; }, (s) => s.items.length);
    */
   use(name) {
      return {
         get: () => this.getState(name),
         set: (updater) => this.setState(name, updater),
         patch: (partial) => this.patch(name, partial),
         watch: (component, callback, selector = null) => this.watch(name, component, callback, selector),
         // watch + an immediate call with the current value (initial render in one line)
         bind: (component, callback, selector = null) => {
            const state = this.getState(name);
            callback(selector ? selector(state) : state);
            return this.watch(name, component, callback, selector);
         },
         has: () => this.has(name),
         destroy: () => this.destroy(name),
      };
   }

   // ============================================
   // WATCH (OBSERVAR CAMBIOS)
   // ============================================

   /**
    * Observar cambios en un contexto
    * @param {string} name - Nombre del contexto
    * @param {HTMLElement} component - Componente Slice para auto-cleanup
    * @param {(value: any) => void} callback - Funcion a ejecutar cuando cambia
    * @param {(state: any) => any} [selector] - Opcional. Funcion para seleccionar campos
    * @returns {string|null} subscriptionId
    *
    * @example
    * // Observar todo el estado
    * slice.context.watch('auth', this, (state) => {
    *    this.render(state);
    * });
    *
    * // Observar un campo especifico
    * slice.context.watch('auth', this, (name) => {
    *    this.$name.textContent = name;
    * }, state => state.user.name);
    *
    * // Observar multiples campos
    * slice.context.watch('auth', this, (data) => {
    *    this.$name.textContent = data.name;
    *    this.$avatar.src = data.avatar;
    * }, state => ({
    *    name: state.user.name,
    *    avatar: state.user.avatar
    * }));
    *
    * // Valores computados
    * slice.context.watch('cart', this, (total) => {
    *    this.$total.textContent = `${total}`;
    * }, state => state.items.reduce((sum, i) => sum + i.price, 0));
    */
   watch(name, component, callback, selector = null) {
      if (!this.contexts.has(name)) {
         slice.logger.logError('ContextManager', `El contexto "${name}" no existe`);
         return null;
      }

      if (!component?.sliceId) {
         slice.logger.logError('ContextManager', 'watch() requiere un componente Slice válido');
         return null;
      }

      if (typeof callback !== 'function') {
         slice.logger.logError('ContextManager', 'El callback debe ser una función');
         return null;
      }

      // Guardar el valor anterior del selector para comparar
      let lastSelectedValue = selector ? this._getSelectedValue(name, selector) : this.getState(name);

      // Crear wrapper que aplica el selector y compara
      const wrappedCallback = (newState, prevState) => {
         if (selector) {
            const newSelectedValue = this._applySelector(newState, selector);
            const prevSelectedValue = this._applySelector(prevState, selector);

            // Solo ejecutar si el valor seleccionado cambió
            if (!this._isEqual(newSelectedValue, prevSelectedValue)) {
               lastSelectedValue = newSelectedValue;
               callback(newSelectedValue);
            }
         } else {
            // Sin selector, siempre ejecutar
            callback(newState);
         }
      };

      // Suscribirse al evento del contexto
      const subscriptionId = slice.events.subscribe(`context:${name}`, wrappedCallback, { component });

      slice.logger.logInfo('ContextManager', `Watch registrado en "${name}" para ${component.sliceId}`);

      return subscriptionId;
   }

   // ============================================
   // UTILIDADES
   // ============================================

   /**
    * Verificar si un contexto existe
    * @param {string} name - Nombre del contexto
    * @returns {boolean}
    */
   has(name) {
      return this.contexts.has(name);
   }

   /**
    * Eliminar un contexto
    * @param {string} name - Nombre del contexto
    * @returns {boolean}
    */
   destroy(name) {
      if (!this.contexts.has(name)) {
         return false;
      }

      const context = this.contexts.get(name);

      // Limpiar storage si existe
      if (context.options.persist) {
         this._removeFromStorage(context.options.storageKey);
      }

      this.contexts.delete(name);

      // Clean up all `context:<name>` subscriptions so destroyed contexts do not leak listeners.
      const eventName = `context:${name}`;
      const bucket = slice.events?.subscriptions?.get(eventName);
      if (bucket) {
         for (const subscriptionId of Array.from(bucket.keys())) {
            slice.events.unsubscribe(eventName, subscriptionId);
         }
      }

      if (slice.events?.emit) {
         slice.events.emit('context:__destroyed', { name });
      }

      slice.logger.logInfo('ContextManager', `Contexto "${name}" eliminado`);

      return true;
   }

   /**
    * Obtener lista de todos los contextos
    * @returns {string[]}
    */
   list() {
      return Array.from(this.contexts.keys());
   }

   // ============================================
   // MÉTODOS PRIVADOS
   // ============================================

   /**
    * Aplicar selector al estado
    */
   _applySelector(state, selector) {
      try {
         return selector(state);
      } catch (error) {
         slice.logger.error('ContextManager', 'Error applying selector', error);
         throw error;
      }
   }

   /**
    * Obtener valor seleccionado del estado actual
    */
   _getSelectedValue(name, selector) {
      const state = this.getState(name);
      return this._applySelector(state, selector);
   }

   /**
    * Comparar dos valores (shallow)
    */
   _isEqual(a, b) {
      // Mismo valor primitivo (incluye NaN === NaN) o referencia
      if (Object.is(a, b)) return true;

      // Si alguno es null/undefined
      if (a == null || b == null) return false;

      // Si no son objetos, ya sabemos que son diferentes
      if (typeof a !== 'object' || typeof b !== 'object') return false;

      // Tipos built-in cuyas propiedades no son enumerables en Object.keys()
      if (a instanceof Date || b instanceof Date) {
         return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime());
      }
      if (a instanceof RegExp || b instanceof RegExp) {
         return a instanceof RegExp && b instanceof RegExp && a.source === b.source && a.flags === b.flags;
      }
      if (a instanceof Set || b instanceof Set) {
         if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
         for (const val of a) {
            if (!b.has(val)) return false;
         }
         return true;
      }
      if (a instanceof Map || b instanceof Map) {
         if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
         for (const [k, val] of a) {
            if (!b.has(k) || !Object.is(b.get(k), val)) return false;
         }
         return true;
      }
      if (Array.isArray(a) || Array.isArray(b)) {
         if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
         for (let i = 0; i < a.length; i += 1) {
            if (!Object.is(a[i], b[i])) return false;
         }
         return true;
      }

      // Comparación shallow de objetos planos
      const keysA = Object.keys(a);
      const keysB = Object.keys(b);

      if (keysA.length !== keysB.length) return false;

      for (const key of keysA) {
         if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) {
            return false;
         }
      }

      return true;
   }

   /**
    * Cargar estado desde localStorage
    */
   _loadFromStorage(storageKey) {
      try {
         const data = localStorage.getItem(storageKey);
         if (data) {
            return JSON.parse(data);
         }
      } catch (error) {
         slice.logger.error('ContextManager', `Error loading data from localStorage "${storageKey}"`, error);
      }
      return null;
   }

   _saveToStorage(name, state, storageKey) {
      try {
         localStorage.setItem(storageKey, JSON.stringify(state));
      } catch (error) {
         slice.logger.error('ContextManager', `Error saving "${name}" to localStorage`, error);
      }
   }

   /**
    * Eliminar estado de localStorage
    */
   _removeFromStorage(storageKey) {
      try {
         localStorage.removeItem(storageKey);
      } catch (error) {
         slice.logger.warn('ContextManager', `Error removing "${storageKey}" from localStorage`, error);
      }
   }
}
