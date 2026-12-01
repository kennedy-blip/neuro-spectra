# Release artifacts

Two files live here and both are read by the in-app **Download .APK** button.

| file | what it is |
|---|---|
| `neuro-spectra-v34.0.0.apk` | the Android package the button serves (see provenance below) |
| `apk-integrity.json` | SHA-256, byte length, structure facts, tag, commit, build time, and the provenance rung |

## Provenance ladder

The downloader reads `apk-integrity.json` **before** it trusts the binary, then
shows the rung it resolved:

| rung | meaning |
|---|---|
| `verified-actions-apk` | Gradle build from `build-and-bundle-apk.yml`; SHA-256 matches the manifest. This is the real, bundled app. |
| `actions-apk-unverified` | an artifact exists but no manifest could be cross-checked. |
| `shipped-android-skeleton` | the deterministic package produced by `scripts/make-skeleton-apk.py`. Installable, but carries no bundled web assets. |
| `dynamic-synthesizer` | nothing on the server; a ZIP/APK bundle is synthesized in the browser so the button never 404s. |

The committed binary is currently a **skeleton** build: this project ships as a
Gradle project under `android/`, and the workflow replaces this file with the
signed build the moment CI runs. The manifest records
`"requiresWebAssets": true` for the skeleton so nothing downstream can mistake
one for the other.

## Rebuilding

```bash
# skeleton (deterministic, no toolchain required)
python3 scripts/make-skeleton-apk.py public/releases
python3 scripts/seal_apk.py --apk public/releases/neuro-spectra-v34.0.0.apk \
  --source skeleton --allow-skeleton --tag v34.0.0-neuro-spectra

# real APK (needs a JDK 17 + Android SDK 35)
cd android && gradle :app:assembleRelease
python3 ../scripts/seal_apk.py --apk app/build/outputs/apk/release/app-release.apk \
  --source actions --tag v34.0.0-neuro-spectra
```

`scripts/seal_apk.py` refuses to emit a manifest for a file that is not a valid
ZIP, is smaller than 1 KiB, or is missing `AndroidManifest.xml` / `classes.dex` /
`resources.arsc`, so a bad build can never be published silently.

## Deployment visibility

The Vercel project ships with **Deployment Protection → Vercel Authentication**
on by default for this team, which makes every URL resolve to a Vercel login
page (HTTP 401). That is a project setting, not a build failure: the deployment
itself reaches `READY` and its inspector link works.

To make the app and the two release files publicly reachable:

1. Vercel dashboard → Project → **Settings → Deployment Protection**
2. Set **Vercel Authentication** to *Disabled* (or scope it to preview only)
3. Redeploy, or wait for the next push to the production branch

Until then, `/releases/neuro-spectra-v34.0.0.apk` and
`/releases/apk-integrity.json` require an authenticated Vercel session, and the
in-app download button will resolve to the in-browser synthesizer instead of the
committed package — which is exactly the fallback the provenance ladder exists
for.
