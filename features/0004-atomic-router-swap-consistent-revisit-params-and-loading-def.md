---
id: "0004"
title: "Atomic Router swap, consistent revisit params and Loading defaults"
repo: "slice.js"
status: done
area: framework
priority: high
created: 2026-12-13
updated: 2026-12-13
target: "4.4.0"
owners: []
related: []
depends_on: []
blocks: []
---

# Atomic Router swap, consistent revisit params and Loading defaults

## Summary

Fix three empirically verified navigation/UX traps in the core framework:
1. Keep the current `#app` view mounted until `await existingComponent.update()` resolves in `Router.handleRoute()` and swap atomically with `replaceChildren()` (eliminating blank frames and detached `this.isConnected === false` behavior).
2. Pass route `params` consistently on cached revisit (`props.params` + `slice.setComponentProps`) instead of flattening `...params` onto `existingComponent.props`.
3. Ship non-flashing `loading` defaults (`delayMs: 150`, `minVisibleMs: 300`) in the starter `src/sliceConfig.json` and evaluate an optional `router:beforeChange` signal so shells can update layout classes before the view swaps.

## Problem / motivation

Verified directly against `Slice/Components/Structural/Router/Router.js` and `src/sliceConfig.json`:

1. **Blank-frame flicker & detached `update()` (`Router.js` L642–L649):**
   - `handleRoute()` clears `targetElement.innerHTML = ''` *before* awaiting `existingComponent.update()`, then calls `targetElement.appendChild(existingComponent)` afterwards.
   - Any async `update()` leaves `#app` empty while waiting, and any check on `this.isConnected` inside `update()` silently evaluates to `false`.
   - On first mount (`L668–L669`), `targetElement.innerHTML = ''; targetElement.appendChild(component);` performs two separate DOM mutations instead of atomic `targetElement.replaceChildren(component)`.
2. **Stale `props.params` on cached revisit (`Router.js` L645 vs L651):**
   - First visit builds the route with `slice.build(componentName, { params, sliceId })` (nesting params under `props.params`).
   - Cached revisit executes `existingComponent.props = { ...existingComponent.props, ...params }`, spreading params flat onto `props` while leaving `props.params` stuck at the first visit's values!
3. **Router timing for shells (`Router.js` L491–L500):**
   - `_performNavigation()` emits `router:change` *after* `await this.onRouteChange()` has already mounted the new view, causing a 1-frame layout jump when an `AppShell` toggles layout width classes on `router:change`.
4. **Loading overlay flash on fast local routes (`src/sliceConfig.json` L69–L71):**
   - The starter `sliceConfig.json` enables `"loading": { "enabled": true }` with no `delayMs`, so `Visual/Loading` defaults to `delayMs: 0` and flashes a 220ms fade-out overlay on 0ms local transitions.

## Proposed direction

1. In `Router.handleRoute()`:
   - For cached components: update props consistently (`{ ...existingComponent.props, params }` AND refresh via `slice.setComponentProps(existingComponent, { params })` when `static props` declares `params`), run `await existingComponent.update()` without blanking `#app` first, and swap atomically via `targetElement.replaceChildren(existingComponent)` (skipping the swap if `existingComponent.parentElement === targetElement` already).
   - For first-time components: replace `targetElement.innerHTML = ''; targetElement.appendChild(component);` with `targetElement.replaceChildren(component)`.
2. Emit `router:beforeChange` (or document `router.beforeEach` as the official pre-swap hook) right before `onRouteChange()`.
3. Update `src/sliceConfig.json` (used by `slice init`) to include `"delayMs": 150, "minVisibleMs": 300` under `"loading"`.

## Alternatives considered

- **Option A (Document workarounds only):** Keep warning apps in the skill to avoid `.isConnected`, manually add `delayMs`, and read both `props.params` and `props`. Leaves traps in every new app.
- **Option B (Fix in `Router.js` + starter config, recommended):** Eliminates the root causes once for all apps while keeping backward compatibility for components reading `this.props.params` or `this.props.<param>`.

## Scope

### In scope
- `Slice/Components/Structural/Router/Router.js` (`handleRoute`, `_performNavigation`)
- `src/sliceConfig.json` starter config (`loading.delayMs`, `loading.minVisibleMs`)
- Real-runtime unit tests in `Slice/tests/`

### Out of scope
- `Visual/MultiRoute` (tracked separately in `slicejs-components:0033`)
- `Visual/Loading` built-in defaults (tracked in `slicejs-components:0034`)

## Compatibility and risk

- **Public API impact:** Additive/bugfix. Components reading `this.props.params` now receive updated params on revisit; consider preserving flat spread temporarily or deprecating if any legacy app reads `this.props.id` directly on revisit.
- **Existing apps affected:** All routed Slice apps with cached route views or `loading.enabled: true`.
- **Migration / breaking change:** Non-breaking if `existingComponent.props` preserves backward compatibility on revisit while setting `params` properly.
- **Security / performance:** Positive — fewer DOM mutations (`replaceChildren`), zero blank frames.

## Validation plan

- Unit tests: `Slice/tests/` covering `Router.handleRoute()` cached revisit (`params`, atomic `replaceChildren`, non-empty `#app` during `update()`), plus `router:beforeChange` ordering if added.
- Browser/e2e tests: `pnpm test:components:gate` (`MultiRoute` / `Route` specs).
- Product check (Conclave): `pnpm verify:conclave`, `pnpm build:conclave`, `pnpm test:conclave`.
- Artifact/release check: `pnpm doctor`.

## Documentation impact

- Framework docs pages: `getting-started/routing.md`, `getting-started/update-method.md`, `slice-config.md`.
- Component docs: cross-link `MultiRoute` once `slicejs-components:0033` lands.
- Skill / agent guidance: update `references/core-model.md`, `references/gotchas-and-diagnostics.md`, `references/architecture-modularization.md` once shipped.
- Workspace docs: no change needed.

## Open questions

- [x] On cached revisit in `Router.handleRoute()`, keep the current view mounted while `await existingComponent.update()` runs and swap atomically with `replaceChildren()` (no-op when the same view stays active).
- [x] Keep spreading `...params` alongside `params` on `existingComponent.props` for backward compatibility while also calling `slice.setComponentProps(existingComponent, { params })` when `static props` declares `params`.
- [x] Emit `router:beforeChange` before rendering and pre-declare it in `EventManager._seedFrameworkEvents()`.

## Decision log

- 2026-12-13 - Created as `proposed` after empirical reproduction against `Router.js` and `src/sliceConfig.json`.
- 2026-12-13 - Promoted to `in-progress`, implemented in `Router.js`, `EventManager.js`, and `src/sliceConfig.json` with unit tests (`Slice/tests/router-revisit-atomic.test.js`, 148/148 passing), verified with `verify:conclave`, documented in `slice.js_docs` + skill `v1.38.0`, and marked `done`.
