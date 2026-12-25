# Releasing ATMR Drop Android

All Android APK compilation and signing happens exclusively in **GitHub Actions** (`.github/workflows/android-build.yml`) — never locally.

## Release Command

```bash
npm run release:android -- patch   # 2.2.0 -> 2.2.1 (versionCode 20201)
npm run release:android -- minor   # 2.2.0 -> 2.3.0 (versionCode 20300)
npm run release:android -- major   # 2.2.0 -> 3.0.0 (versionCode 30000)
```

## Versioning

- Source of truth: `package.json` (`X.Y.Z`)
- Android `versionCode = (major * 10000) + (minor * 100) + patch` (e.g. `2.2.0` -> `20200`)

## Required GitHub Secrets & Variables

- `ANDROID_KEYSTORE_BASE64`: Base64-encoded `atmr-drop-release.p12`
- `ANDROID_KEYSTORE_PASSWORD`: Keystore store password
- `ANDROID_KEY_ALIAS`: `atmr-drop-key`
- `ANDROID_KEY_PASSWORD`: Key password (same as store password for PKCS#12)
- `ATMR_APK_DEPLOY_KEY`: Deploy key matching Cloudflare Worker secret `APK_DEPLOY_KEY`
- Variable `ANDROID_CERT_SHA256`: Expected certificate SHA-256 fingerprint (`c523a06d0c83b3c34ecb019a39fd4973153ca23691115211100dc61eb9f0e881`)

## Keystore Safety

Keep an offline encrypted backup of `android/app/atmr-drop-release.p12`. Never regenerate the signing keystore — changing the certificate causes Android to reject seamless in-app upgrades (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`).
