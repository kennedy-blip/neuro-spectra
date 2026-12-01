# Release artifacts

`neuro-spectra-v34.0.0.apk` is produced by
`.github/workflows/build-and-bundle-apk.yml` and committed back here together
with `apk-integrity.json` (SHA-256, byte length, commit, build timestamp).

Until that workflow has run, the in-app downloader does not 404: it detects the
absent artifact and synthesizes a deterministic, ZIP-structured APK bundle in the
browser, hashing and streaming it with byte-level progress. The badge in the APK
modal always names the source (`github-actions-release` vs `dynamic-synthesizer`),
so an operator can tell a signed build from a fallback.

`sample-stimulus.rgb` is a 600-frame (10 s) 12 Hz red→cyan alternation clip in raw
RGB24 at 48×32, used by the epilepsy module to demonstrate the saturated-red
chromatic path of the ITU-R BT.1702 analyser against a real frame buffer.
