# 0012. MIT + CLA; no GPL, no Commons Clause

**Context.** Open source so users can trust and contribute; a Pro version may be sold later.

**Decision.** Code is MIT, copyright held by betaloop. Every PR needs a signed CLA (allows other licenses later). Dependencies only with licenses
on the whitelist: no GPL/AGPL/LGPL, and also block "MIT + Commons Clause", BUSL, SSPL, Elastic, PolyForm, non-commercial.

**Consequences.**
- `npm run licenses` (CI) reads the **actual license file** of every package, not just the `license` field; manual review results are recorded in
  `scripts/license-review.json`, keyed by `name@version`.
- Native code bundled with a package that ships no notices: the notices go in `third_party/` and ship with the app.
- No models shipped; `adapters/models/registry.ts` holds the URL, SHA-256 and license whitelist of each model.
- Examples of choices made for license reasons: macOS `afconvert` instead of ffmpeg; `opusscript` (WASM) instead of a native module.
