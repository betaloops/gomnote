# third_party

License texts of bundled native code that the npm packages do not ship themselves.
`npm run licenses` (scripts/licenses.mjs) fails when the installed version
has no folder here, so an upgrade cannot ship without its notices.

## onnxruntime-<version>/

`onnxruntime-node` bundles the native ONNX Runtime library (`libonnxruntime.*.dylib`), but its
npm package has no LICENSE or ThirdPartyNotices file. Both files here are copied unchanged from
Microsoft's PyPI release of the same version, because github.com/microsoft/onnxruntime returned
404 when they were collected (2026-12-02).

| Version | Source | SHA-256 of the source wheel |
|---|---|---|
| 1.31.1 | `onnxruntime-1.31.1-cp313-cp313-macosx_14_0_arm64.whl` (pypi.org), files `onnxruntime/LICENSE`, `onnxruntime/ThirdPartyNotices.txt` | `e4ad067d36e2220218e085d7223283b2ee1bc73d887e811fd14d21cf901a11ee` |

To update after an upgrade: download the wheel of the new version from PyPI (or the release
from GitHub, if the repository is back), check its SHA-256 against PyPI, extract only these two
files into `onnxruntime-<new version>/`, read them (no Commons Clause, BUSL, SSPL, GPL family…),
and record the review in `scripts/license-review.json`.
