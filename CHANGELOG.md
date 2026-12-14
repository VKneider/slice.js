# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [4.4.0] - 2026-12-14

### Added

- `Router`: atomic `replaceChildren` swap on route transitions, consistent `params` forwarded on
  revisits, `router:beforeChange` event, and sensible `Loading` defaults for routed views.

### Fixed

- Development mode no longer fetches `/bundles/bundle.config.json` (which only exists in production
  builds), guards against HTML SPA-fallback responses when loading bundle config, and returns
  `404 text/plain` for missing `/bundles/*` assets instead of `index.html`.
- Guarded `debugger.attachDebugMode` when the debugger is gated off in production builds.
- Hardened `Router` popstate and navigation guards, server security/CORS handling, `EventManager`,
  `ContextManager`, `Controller`, and `ThemeManager`.
- Hardened `Logger` and all 6 Structural DevTools panels for Light/Dark themes and runtime safety.

## [4.3.0] - 2026-11-16

### Security

- Production (`slice start` / `createSliceServer`) no longer exposes the `/dist` tree. It only mirrors
  `/dist/bundles/` for legacy assets; `/Components`, declarations, app config and source maps are not
  served. Requests for `.map`, `.d.ts`, `.env`, `package.json` or `node_modules` are rejected with
  404/403 before the SPA fallback.
- Production decodes percent-encoded request paths before the security checks, closing the
  `/%2eenv` bypass (`express.static` decodes, `req.path` does not). The same decoded path is used by
  `securityMiddleware`, the framework protection middleware, the suspicious-request logger and the
  production static guard.
- Production serves `/slice-events.generated.js` when the build emits it **and**
  `events.ui.enabled` is true, so the event debugger's dynamic import works in `slice start` and
  matches the static export. With the debugger UI off the file is not exposed.

### Changed

- Server logs are quiet by default. The startup banner is a single line, per-request bundle logs are
  debug-only, and security warnings (blocked paths, suspicious requests, framework files accessed
  without a valid referer) are deduplicated and printed only with `SLICE_DEBUG=1`. The security rules
  themselves are unchanged.

## [4.2.0] - 2026-10-29

### Added

- `slice.t.list(key, params?)` reads a dictionary array for the active locale (string items are
  formatted, records are returned as-is); `slice.t.ref.list()` is the prop marker and refreshes the
  whole array on a locale change. Missing or non-array values return `[]` with one warning.
- `slice.t.content(name)` loads `<translator.path>/content/<name>.json` once and resolves every
  `copy: { en, es }` branch for the active locale, flattening nested nodes. `slice.t.localized(value)`
  is the primitive for a one-off localized value.
- Content documents are served from `src/locales/content/` in development and `dist/locales/content/`
  in production, and `api/framework/content.js` exposes `readContent()` / `resolveContentFor()` for
  server-side SEO.
- `slice translator check` validates `t.list` keys, `t.content` document names and each content
  `copy` (every locale present, same shape, no empty strings); the doctor Translator row uses the
  same scan.
- SEO: a `${param}` route can declare `sitemap.paths` (strings or parameter objects); `buildSitemap`
  expands every value into one URL per locale with alternates, and the validator rejects a value
  missing one of the pattern's parameters.

## [4.1.1] - 2026-10-28

### Added

- `api/framework/seo.js`, exported as `slicejs-web-framework/api/framework/seo.js`: per-route
  metadata, `<head>` tags, canonical URLs, JSON-LD and sitemap generation, with a separate image
  manifest that the server merges.
- The fallback serves prerendered per-route HTML: each indexable route gets its own `<head>`, and an
  unknown path answers 404 with `noindex, nofollow` instead of a 200 shell.
- The router keeps `document.title` in sync with the matched route metadata.
- `createSliceServer()` exposes the app before the terminal fallback, so middleware mounted between
  the factory and `start()` runs for every page route.
- `slice build --compress` support: `.br`/`.gz` siblings are served with `Content-Encoding` and
  `Vary: Accept-Encoding`, without re-compressing the response.

### Fixed

- Bundles served from a precompressed build had no `Cache-Control`. The precompressed handler runs
  before `/bundles/`, so unstale bundles fell back to heuristic caching; bundle URLs (including
  `bundle.config.json` and the `/dist/bundles/` mirror) are now always `no-store`.
- The dev-deps optimizer tests pass on Windows.

### Packaging

- The tarball no longer ships `api/framework/*.test.js`; `scripts/check-pack.mjs` now flags them.
