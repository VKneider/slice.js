   import Log from './Log.js';

const logTypes = {
   ERROR: 'error',
   WARN: 'warn',
   INFO: 'info',
   DEBUG: 'debug',
};

const MAX_LOGS = 1000;

export default class Logger {
   constructor() {
      this.logs = [];
      this._logListeners = new Set();
      this.logEnabled = slice.loggerConfig?.enabled !== false;
      this.showLogsConfig = slice.loggerConfig?.showLogs;

      this.showLog = function showLog(log) {
         if (!this.showLogsConfig) return;

         const logType = log.logType;

         Object.keys(this.showLogsConfig).forEach((logConfig) => {
            const cfg = this.showLogsConfig[logConfig];
            if (!cfg) return;
            // Support both "warn" and "warning" (the starter sliceConfig.json uses "warning": true).
            const isEnabled =
               cfg[logType] === true || (logType === logTypes.WARN && cfg.warning === true);
            if (!isEnabled) return;

            switch (logConfig) {
               case 'console': {
                  const prefix = `[Slice:${logType.toUpperCase()}] ${log.componentCategory || 'App'} - ${log.componentSliceId} - ${log.message}`;
                  switch (logType) {
                     case logTypes.ERROR:
                        if (log.error) console.error(prefix, log.error);
                        else console.error(prefix);
                        break;
                     case logTypes.WARN:
                        if (log.error) console.warn(prefix, log.error);
                        else console.warn(prefix);
                        break;
                     case logTypes.INFO:
                        if (log.error) console.info(prefix, log.error);
                        else console.info(prefix);
                        break;
                     case logTypes.DEBUG:
                        if (log.error) console.debug(prefix, log.error);
                        else console.debug(prefix);
                        break;
                     default:
                        console.log(prefix);
                  }
                  break;
               }
            }
         });
      };
   }

   createLog(logType, componentSliceId, message, error = null) {
      if (!this.logEnabled) return;
      let componentName;

      try {
         componentName = slice.controller.activeComponents.get(componentSliceId).constructor.name;
      } catch (_err) {
         componentName = componentSliceId;
      }

      let componentCategory = slice?.controller?.getComponentCategory?.(componentName) || 'Unknown';
      if (componentSliceId === 'Slice' || componentSliceId === 'ThemeManager') componentCategory = 'Structural';
      const log = new Log(logType, componentCategory, componentSliceId, message, error);
      this.logs.push(log);
      if (this.logs.length > MAX_LOGS) {
         this.logs.splice(0, this.logs.length - MAX_LOGS);
      }
      this.showLog(log);
      for (const listener of this._logListeners) {
         try { listener(log); } catch (_) { }
      }
   }

   /**
    * Log an error message.
    * @param {string} componentSliceId
    * @param {string} message
    * @param {any} [error]
    * @returns {void}
    */
   error(componentSliceId, message, error) {
      this.createLog(logTypes.ERROR, componentSliceId, message, error);
   }

   /**
    * Log a warning message.
    * @param {string} componentSliceId
    * @param {string} message
    * @param {any} [error]
    * @returns {void}
    */
   warn(componentSliceId, message, error) {
      this.createLog(logTypes.WARN, componentSliceId, message, error);
   }

   /**
    * Log an info message.
    * @param {string} componentSliceId
    * @param {string} message
    * @param {any} [error]
    * @returns {void}
    */
   info(componentSliceId, message, error) {
      this.createLog(logTypes.INFO, componentSliceId, message, error);
   }

   /**
    * Log a debug message.
    * @param {string} componentSliceId
    * @param {string} message
    * @param {any} [error]
    * @returns {void}
    */
   debug(componentSliceId, message, error) {
      this.createLog(logTypes.DEBUG, componentSliceId, message, error);
   }

   // ── Retrocompatibilidad: métodos antiguos redirigen a los nuevos ──

   /** @deprecated Use .error() instead */
   logError(componentSliceId, message, error) {
      this.error(componentSliceId, message, error);
   }

   /** @deprecated Use .warn() instead */
   logWarning(componentSliceId, message, error) {
      this.warn(componentSliceId, message, error);
   }

   /** @deprecated Use .info() instead */
   logInfo(componentSliceId, message, error) {
      this.info(componentSliceId, message, error);
   }

   /**
    * Subscribe to new log entries in real time.
    * @param {Function} callback — receives the Log instance
    * @returns {Function} the same callback (for passing to offLog)
    */
   onLog(callback) {
      if (typeof callback === 'function') {
         this._logListeners.add(callback);
      }
      return callback;
   }

   /**
    * Unsubscribe a previously registered listener.
    * @param {Function} callback
    * @returns {void}
    */
   offLog(callback) {
      this._logListeners.delete(callback);
   }

   /**
    * Get all logs.
    * @returns {Array}
    */
   getLogs() {
      return this.logs;
   }

   /**
    * Clear all logs.
    * @returns {void}
    */
   clearLogs() {
      this.logs = [];
      for (const listener of this._logListeners) {
         try { listener(null); } catch (_) { }
      }
   }

   /**
    * Filter logs by type.
    * @param {string} type
    * @returns {Array}
    */
   getLogsByLogType(type) {
      return this.logs.filter((log) => log.logType === type);
   }

   /**
    * Filter logs by component category.
    * @param {string} componentCategory
    * @returns {Array}
    */
   getLogsByComponentCategory(componentCategory) {
      return this.logs.filter((log) => log.componentCategory === componentCategory);
   }

   /**
    * Filter logs by component sliceId.
    * @param {string} componentSliceId
    * @returns {Array}
    */
   getLogsByComponent(componentSliceId) {
      return this.logs.filter((log) => log.componentSliceId === componentSliceId);
   }
}
