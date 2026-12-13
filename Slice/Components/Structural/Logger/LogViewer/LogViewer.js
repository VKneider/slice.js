const LV_BADGE_LABEL = { error: 'ERR', warn: 'WRN', info: 'INF', debug: 'DBG' };

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatTime(d) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, function (m) {
    if (m === '&') return '&amp;';
    if (m === '<') return '&lt;';
    if (m === '>') return '&gt;';
    if (m === '"') return '&quot;';
    return '&#39;';
  });
}

let nextLogUid = 1;
const logUidMap = new WeakMap();
function getLogUid(log) {
  if (!log || typeof log !== 'object') return '0';
  let uid = logUidMap.get(log);
  if (!uid) {
    uid = String(nextLogUid++);
    logUidMap.set(log, uid);
  }
  return uid;
}

export default class LogViewer extends HTMLElement {
  constructor() {
    super();
    this._initialized = false;
    this._isOpen = false;
    this._logCount = 0;
    this._filters = new Set();
    this._componentFilter = '';
    this._queryFilter = '';
    this._dragState = null;
    this._logHandler = null;
    this._dragCleanup = null;
    this._queryTimer = null;
    this._rafId = null;
    this._expandedLogIds = new Set();
    this._lastComponentOptionsKey = '';
  }

  init() {
    if (this._initialized) return;
    this._initialized = true;

    slice.stylesManager.registerComponentStyles('LogViewer', productionOnlyCSS());
    this.innerHTML = productionOnlyHtml();

    this.$header = this.querySelector('.lv__header');
    this.$body = this.querySelector('[data-body]');
    this.$count = this.querySelector('[data-count]');
    this.$componentSelect = this.querySelector('[data-component-select]');
    this.$queryInput = this.querySelector('[data-query-input]');

    this.addEventListener('mousedown', () => {
      slice._bringDevPanelToFront?.(this);
    });

    this._attachDrag();
    this._attachFilterClicks();
    this._attachClear();
    this._attachMinimize();
    this._attachClose();
    this._attachBodyClick();
    this._attachComponentSelect();
    this._attachQueryInput();
    this._render();
  }

  open() {
    if (!this._initialized) this.init();
    this._isOpen = true;
    this.style.display = '';
    this.removeAttribute('data-minimized');
    slice._bringDevPanelToFront?.(this);
    this._subscribeLogger();
    this._render();
    return true;
  }

  close() {
    this._isOpen = false;
    this.style.display = 'none';
    this._unsubscribeLogger();
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    return false;
  }

  toggle() {
    return this._isOpen ? this.close() : this.open();
  }

  disconnectedCallback() {
    this._detach();
  }

  beforeDestroy() {
    this._detach();
  }

  _detach() {
    this._unsubscribeLogger();
    if (this._dragCleanup) {
      this._dragCleanup();
      this._dragCleanup = null;
    }
    if (this._queryTimer) {
      clearTimeout(this._queryTimer);
      this._queryTimer = null;
    }
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  /* -- drag -- */
  _attachDrag() {
    const header = this.$header;
    if (!header) return;

    const onDown = (e) => {
      if (e.target.closest('button')) return;
      const rect = this.getBoundingClientRect();
      this._dragState = {
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top
      };
      this.style.right = 'auto';
      this.style.bottom = 'auto';
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    };

    const onMove = (e) => {
      if (!this._dragState) return;
      const rect = this.getBoundingClientRect();
      const maxX = Math.max(0, window.innerWidth - rect.width);
      const maxY = Math.max(0, window.innerHeight - rect.height);
      const x = Math.min(Math.max(e.clientX - this._dragState.offsetX, 0), maxX);
      const y = Math.min(Math.max(e.clientY - this._dragState.offsetY, 0), maxY);
      this.style.left = `${x}px`;
      this.style.top = `${y}px`;
    };

    const onUp = () => {
      this._dragState = null;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };

    header.addEventListener('mousedown', onDown);
    this._dragCleanup = () => {
      header.removeEventListener('mousedown', onDown);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
  }

  /* -- filter buttons -- */
  _attachFilterClicks() {
    const btns = this.querySelectorAll('.lv__filter');
    for (const btn of btns) {
      btn.addEventListener('click', () => {
        const type = btn.dataset.filter;
        if (btn.hasAttribute('data-active')) {
          btn.removeAttribute('data-active');
          this._filters.delete(type);
        } else {
          btn.setAttribute('data-active', '');
          this._filters.add(type);
        }
        this._render();
      });
    }
  }

  /* -- clear -- */
  _attachClear() {
    const btn = this.querySelector('.lv__clear');
    if (!btn) return;
    btn.addEventListener('click', () => {
      if (slice.logger && typeof slice.logger.clearLogs === 'function') {
        slice.logger.clearLogs();
      } else if (slice.logger && Array.isArray(slice.logger.logs)) {
        slice.logger.logs = [];
      }
      this._componentFilter = '';
      this._expandedLogIds.clear();
      this._lastComponentOptionsKey = '';
      if (this.$componentSelect) this.$componentSelect.value = '';
      this._logCount = 0;
      this._render();
    });
  }

  /* -- minimize -- */
  _attachMinimize() {
    const btn = this.querySelector('.lv__minimize');
    if (!btn) return;
    btn.addEventListener('click', () => {
      if (this.hasAttribute('data-minimized')) {
        this.removeAttribute('data-minimized');
        btn.textContent = '\u2212';
      } else {
        this.setAttribute('data-minimized', '');
        btn.textContent = '\u25a1';
      }
    });
  }

  /* -- close -- */
  _attachClose() {
    const btn = this.querySelector('.lv__close');
    if (!btn) return;
    btn.addEventListener('click', () => {
      this.close();
    });
  }

  /* -- expand error detail on click -- */
  _attachBodyClick() {
    if (!this.$body) return;
    this.$body.addEventListener('click', (e) => {
      // Allow users to drag-select text without toggling stack expansion.
      if (window.getSelection && String(window.getSelection()).length > 0) return;
      const entry = e.target.closest('.lv__entry');
      if (!entry) return;
      const hasErr = entry.querySelector('.lv__entry-error');
      if (!hasErr) return;
      const uid = entry.dataset.logId;
      const nowExpanded = entry.toggleAttribute('data-expanded');
      if (uid) {
        if (nowExpanded) this._expandedLogIds.add(uid);
        else this._expandedLogIds.delete(uid);
      }
    });
  }

  /* -- component select -- */
  _attachComponentSelect() {
    if (!this.$componentSelect) return;
    this.$componentSelect.addEventListener('change', () => {
      this._componentFilter = this.$componentSelect.value;
      this._render();
    });
  }

  /* -- query text input (debounced) -- */
  _attachQueryInput() {
    if (!this.$queryInput) return;
    this.$queryInput.addEventListener('input', () => {
      if (this._queryTimer) clearTimeout(this._queryTimer);
      this._queryTimer = setTimeout(() => {
        this._queryFilter = this.$queryInput.value.trim().toLowerCase();
        this._render();
      }, 150);
    });
  }

  /* -- real-time subscription via logger.onLog (deduplicated) -- */
  _subscribeLogger() {
    if (this._logHandler) return;
    const logger = slice.logger;
    if (!logger || typeof logger.onLog !== 'function') return;
    this._logHandler = logger.onLog(() => {
      if (!this._isOpen) return;
      if (this._rafId) return;
      this._rafId = requestAnimationFrame(() => {
        this._rafId = null;
        if (this._isOpen) this._render();
      });
    });
  }

  _unsubscribeLogger() {
    const logger = slice.logger;
    if (this._logHandler && logger && typeof logger.offLog === 'function') {
      logger.offLog(this._logHandler);
    }
    this._logHandler = null;
  }

  /* -- render -- */
  _render() {
    const logger = slice.logger;
    if (!this.$body) return;
    if (!logger || !Array.isArray(logger.logs)) {
      if (this.$count) this.$count.textContent = '0';
      this.$body.innerHTML = '<div class="lv__empty"><span>Logger disabled</span></div>';
      return;
    }

    const logs = logger.logs;
    this._logCount = logs.length;

    const filters = this._filters;
    const hasFilters = filters.size > 0;
    const hasComponent = this._componentFilter !== '';
    const hasQuery = this._queryFilter !== '';

    if (this.$count) {
      this.$count.textContent = String(logs.length);
    }

    /* refresh component select options only when the component list actually changes */
    if (this.$componentSelect) {
      const components = [...new Set(logs.map((l) => l.componentSliceId).filter(Boolean))].sort();
      const key = components.join('\0');
      if (key !== this._lastComponentOptionsKey) {
        this._lastComponentOptionsKey = key;
        const currentVal = this._componentFilter;
        let opts = '<option value="">All components</option>';
        for (const c of components) {
          const sel = c === currentVal ? ' selected' : '';
          opts += `<option value="${escapeHtml(c)}"${sel}>${escapeHtml(c)}</option>`;
        }
        this.$componentSelect.innerHTML = opts;
        if (currentVal && !components.includes(currentVal)) {
          this._componentFilter = '';
          this.$componentSelect.value = '';
        }
      }
    }

    if (logs.length === 0) {
      this.$body.innerHTML = '<div class="lv__empty"><span class="lv__empty-icon">&#128225;</span><span>No logs yet</span></div>';
      return;
    }

    let filtered = logs;
    if (hasFilters) filtered = filtered.filter((log) => filters.has(log.logType));
    if (hasComponent) filtered = filtered.filter((log) => log.componentSliceId === this._componentFilter);
    if (hasQuery) {
      filtered = filtered.filter((log) =>
        (log.message || '').toLowerCase().includes(this._queryFilter) ||
        (log.componentSliceId || '').toLowerCase().includes(this._queryFilter)
      );
    }
    const reversed = [...filtered].reverse();

    if (reversed.length === 0) {
      this.$body.innerHTML = '<div class="lv__empty"><span class="lv__empty-icon">&#128269;</span><span>No matches</span></div>';
      return;
    }

    const prevScrollTop = this.$body.scrollTop;
    const prevScrollHeight = this.$body.scrollHeight;

    let html = '';
    for (const log of reversed) {
      const rawType = String(log.logType || 'info').toLowerCase();
      const type = LV_BADGE_LABEL[rawType] ? rawType : 'info';
      const uid = getLogUid(log);
      const expandedAttr = this._expandedLogIds.has(uid) ? ' data-expanded' : '';
      const ts = formatTime(log.timestamp instanceof Date ? log.timestamp : new Date(log.timestamp));
      const badge = LV_BADGE_LABEL[type] || 'INF';
      const component = escapeHtml(log.componentSliceId || '');
      const msg = escapeHtml(log.message || '');

      let errHtml = '';
      if (log.error) {
        const stack = log.error.stack || String(log.error);
        errHtml = `<div class="lv__entry-error">${escapeHtml(stack)}</div>`;
      }

      html += `<div class="lv__entry lv__entry--${type}" data-log-id="${uid}"${expandedAttr}>
        <span class="lv__entry-time">${ts}</span>
        <span class="lv__entry-badge">${badge}</span>
        <div class="lv__entry-body">
          <div class="lv__entry-component">${component}</div>
          <div class="lv__entry-message">${msg}</div>
          ${errHtml}
        </div>
      </div>`;
    }

    this.$body.innerHTML = html;

    // Preserve reading position when user scrolled down into older logs; stay pinned at top when at 0.
    if (prevScrollTop <= 2) {
      this.$body.scrollTop = 0;
    } else {
      const delta = this.$body.scrollHeight - prevScrollHeight;
      this.$body.scrollTop = Math.max(0, prevScrollTop + Math.max(0, delta));
    }
  }
}

customElements.define('slice-log-viewer', LogViewer);

function productionOnlyCSS() {
  return `/* ── LogViewer (Structural) ── */
slice-log-viewer {
  --si-accent: var(--primary-color, #6ee7ff);
  --si-surface: var(--primary-background-color, #1e1e2e);
  --si-raised: var(--secondary-background-color, #252736);
  --si-raised-2: var(--tertiary-background-color, #2d3042);
  --si-border: var(--medium-color, #555);
  --si-text: var(--font-primary-color, #cdd6f4);
  --si-dim: var(--font-secondary-color, #a6adc8);
  --si-danger: var(--danger-color, #f38ba8);
  --si-warning: var(--warning-color, #f9e2af);
  --si-info: var(--secondary-color, #89dceb);
  --si-mono: ui-monospace, 'SF Mono', 'Cascadia Code', 'Fira Code', 'Consolas', monospace;
  position: fixed;
  z-index: 2147483500;
  bottom: 24px;
  right: 24px;
  width: min(540px, calc(100vw - 32px));
  height: 380px;
  max-height: calc(100vh - 48px);
  display: block;
  font-family: var(--si-mono);
  font-size: 12px;
  line-height: 1.5;
  color: var(--si-text);
  border: 1px solid color-mix(in srgb, var(--si-border) 65%, transparent);
  border-radius: 12px;
  background: var(--si-surface);
  box-shadow: 0 20px 52px -12px rgba(0, 0, 0, .45), 0 0 0 1px color-mix(in srgb, var(--si-border) 25%, transparent);
  overflow: hidden;
  resize: both;
  min-width: 280px;
  min-height: 200px;
  box-sizing: border-box;
}

slice-log-viewer *,
slice-log-viewer *::before,
slice-log-viewer *::after {
  box-sizing: border-box;
}

slice-log-viewer .lv {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  width: 100%;
}

slice-log-viewer[data-minimized] {
  height: auto !important;
  resize: none;
  min-height: 0;
}

slice-log-viewer[data-minimized] .lv__toolbar,
slice-log-viewer[data-minimized] .lv__body {
  display: none;
}

slice-log-viewer .lv__header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  padding: 9px 10px 9px 14px;
  background:
    radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--si-accent) 12%, transparent), transparent 60%),
    var(--si-raised);
  border-bottom: 1px solid color-mix(in srgb, var(--si-border) 45%, transparent);
  cursor: grab;
  user-select: none;
}

slice-log-viewer .lv__header:active { cursor: grabbing; }

slice-log-viewer .lv__header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

slice-log-viewer .lv__title {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: .14em;
  text-transform: uppercase;
  color: var(--si-text);
  white-space: nowrap;
}

slice-log-viewer .lv__count {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--si-accent) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--si-accent) 30%, transparent);
  color: var(--si-accent);
  font-variant-numeric: tabular-nums;
}

slice-log-viewer .lv__header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  flex-wrap: wrap;
}

slice-log-viewer .lv__filter,
slice-log-viewer .lv__clear,
slice-log-viewer .lv__minimize,
slice-log-viewer .lv__close {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  font-size: 10px;
  font-weight: 600;
  padding: 3px 7px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--si-border) 40%, transparent);
  color: var(--si-dim);
  background: var(--si-surface);
  transition: background .12s ease, color .12s ease, border-color .12s ease;
  font-family: inherit;
  line-height: 1.4;
}

slice-log-viewer .lv__filter:focus-visible,
slice-log-viewer .lv__clear:focus-visible,
slice-log-viewer .lv__minimize:focus-visible,
slice-log-viewer .lv__close:focus-visible {
  outline: 2px solid var(--si-accent);
  outline-offset: 1px;
}

slice-log-viewer .lv__filter:hover,
slice-log-viewer .lv__clear:hover,
slice-log-viewer .lv__minimize:hover,
slice-log-viewer .lv__close:hover {
  background: var(--si-raised-2);
  color: var(--si-text);
  border-color: color-mix(in srgb, var(--si-accent) 50%, transparent);
}

slice-log-viewer .lv__filter[data-active][data-filter="error"] {
  background: var(--si-danger);
  border-color: var(--si-danger);
  color: var(--danger-contrast, #fff);
}

slice-log-viewer .lv__filter[data-active][data-filter="warn"] {
  background: var(--si-warning);
  border-color: var(--si-warning);
  color: var(--warning-contrast, #111);
}

slice-log-viewer .lv__filter[data-active][data-filter="info"] {
  background: var(--si-info);
  border-color: var(--si-info);
  color: var(--secondary-color-contrast, #fff);
}

slice-log-viewer .lv__filter[data-active][data-filter="debug"] {
  background: var(--si-accent);
  border-color: var(--si-accent);
  color: var(--primary-color-contrast, #fff);
}

slice-log-viewer .lv__clear { margin-left: 2px; }

slice-log-viewer .lv__minimize,
slice-log-viewer .lv__close {
  font-size: 13px;
  line-height: 1;
  padding: 3px 7px;
}

slice-log-viewer .lv__toolbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: var(--si-surface);
  border-bottom: 1px solid color-mix(in srgb, var(--si-border) 35%, transparent);
}

slice-log-viewer .lv__component-select {
  all: unset;
  box-sizing: border-box;
  flex: 0 0 auto;
  max-width: 170px;
  font-size: 11px;
  font-weight: 600;
  font-family: inherit;
  color: var(--si-text);
  background: var(--si-raised);
  border: 1px solid color-mix(in srgb, var(--si-border) 45%, transparent);
  padding: 4px 22px 4px 8px;
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8' viewBox='0 0 8 8'%3E%3Cpath fill='%23888fa6' d='M2 2.5l2 2 2-2'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 6px center;
  appearance: none;
  -webkit-appearance: none;
}

slice-log-viewer .lv__component-select:hover {
  border-color: color-mix(in srgb, var(--si-accent) 50%, transparent);
}

slice-log-viewer .lv__component-select option {
  background: var(--si-surface);
  color: var(--si-text);
  font-size: 11px;
}

slice-log-viewer .lv__query-input {
  all: unset;
  box-sizing: border-box;
  flex: 1;
  min-width: 0;
  font-size: 11px;
  font-family: inherit;
  color: var(--si-text);
  background: var(--si-raised);
  border: 1px solid color-mix(in srgb, var(--si-border) 45%, transparent);
  padding: 4px 8px;
  border-radius: 7px;
  transition: border-color .12s ease;
}

slice-log-viewer .lv__query-input::placeholder {
  color: var(--si-dim);
}

slice-log-viewer .lv__query-input:focus {
  border-color: var(--si-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--si-accent) 18%, transparent);
}

slice-log-viewer .lv__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 4px 0;
  cursor: auto;
  user-select: text;
}

slice-log-viewer .lv__body::-webkit-scrollbar { width: 7px; }
slice-log-viewer .lv__body::-webkit-scrollbar-track { background: transparent; }
slice-log-viewer .lv__body::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--si-border) 55%, transparent);
  border-radius: 4px;
}

slice-log-viewer .lv__entry {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--si-border) 22%, transparent);
  transition: background .1s ease;
  cursor: pointer;
}

slice-log-viewer .lv__entry:hover {
  background: color-mix(in srgb, var(--si-accent) 6%, transparent);
}

slice-log-viewer .lv__entry:last-child { border-bottom: none; }

slice-log-viewer .lv__entry-time {
  font-size: 10px;
  color: var(--si-dim);
  white-space: nowrap;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  margin-top: 1px;
  user-select: text;
}

slice-log-viewer .lv__entry-badge {
  font-size: 9px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
  text-transform: uppercase;
  letter-spacing: .04em;
  flex-shrink: 0;
  margin-top: 1px;
  user-select: none;
}

slice-log-viewer .lv__entry--error .lv__entry-badge {
  background: var(--si-danger);
  color: var(--danger-contrast, #fff);
}

slice-log-viewer .lv__entry--warn .lv__entry-badge {
  background: var(--si-warning);
  color: var(--warning-contrast, #111);
}

slice-log-viewer .lv__entry--info .lv__entry-badge {
  background: var(--si-info);
  color: var(--secondary-color-contrast, #fff);
}

slice-log-viewer .lv__entry--debug .lv__entry-badge {
  background: color-mix(in srgb, var(--si-border) 45%, transparent);
  color: var(--si-text);
}

slice-log-viewer .lv__entry-body {
  flex: 1;
  min-width: 0;
  user-select: text;
}

slice-log-viewer .lv__entry-component {
  font-size: 10px;
  font-weight: 700;
  color: var(--si-text);
  margin-bottom: 1px;
  user-select: text;
}

slice-log-viewer .lv__entry-message {
  font-size: 11px;
  color: var(--si-dim);
  word-break: break-word;
  line-height: 1.45;
  user-select: text;
}

slice-log-viewer .lv__entry--error .lv__entry-message { color: var(--si-danger); }
slice-log-viewer .lv__entry--warn .lv__entry-message { color: color-mix(in srgb, var(--si-warning) 85%, var(--si-text)); }

slice-log-viewer .lv__entry-error {
  display: none;
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--si-border) 45%, transparent);
  background: color-mix(in srgb, var(--si-border) 16%, var(--si-surface));
  font-size: 10.5px;
  color: var(--si-text);
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
  line-height: 1.5;
  max-height: 180px;
  overflow-y: auto;
  user-select: text;
}

slice-log-viewer .lv__entry[data-expanded] .lv__entry-error { display: block; }

slice-log-viewer .lv__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  gap: 6px;
  color: var(--si-dim);
  font-size: 12px;
}

slice-log-viewer .lv__empty-icon {
  font-size: 24px;
  opacity: .5;
  line-height: 1;
}
`;
}

function productionOnlyHtml() {
  return `<div class="lv">
  <div class="lv__header">
    <div class="lv__header-left">
      <span class="lv__title">Log Console</span>
      <span class="lv__count" data-count>0</span>
    </div>
    <div class="lv__header-actions">
      <button class="lv__filter" data-filter="error" title="Show errors only">Error</button>
      <button class="lv__filter" data-filter="warn" title="Show warnings only">Warn</button>
      <button class="lv__filter" data-filter="info" title="Show info only">Info</button>
      <button class="lv__filter" data-filter="debug" title="Show debug only">Debug</button>
      <button class="lv__clear" title="Clear all logs">Clear</button>
      <button class="lv__minimize" title="Minimize" aria-label="Minimize">&minus;</button>
      <button class="lv__close" title="Close" aria-label="Close">&times;</button>
    </div>
  </div>
  <div class="lv__toolbar">
    <select class="lv__component-select" data-component-select>
      <option value="">All components</option>
    </select>
    <input class="lv__query-input" data-query-input type="text" placeholder="Search logs..." />
  </div>
  <div class="lv__body" data-body></div>
</div>`;
}
