# AI Manager — Developer & APK Workstation

Full-stack web developer & Android APK workstation with dual-pane File Manager, Archive Manager, Universal Code Studio (Editor, Live Preview, Hex, Diff), Binary APK Workshop & Tap-to-Code Explorer, Gemini Coding Agent, Build Center, Confined Terminal, Google Drive sync, Firebase Cloud Sync, and **Dark / Light / System** themes.

## Build & Download Android APK via GitHub Releases

This repository includes a preconfigured **Capacitor Android** project (`capacitor.config.json`, `android/`) and a **GitHub Actions** workflow (`.github/workflows/build-android-apk.yml`).

1. **Push this repository to GitHub** (`main` or `master`, or push a version tag like `v1.0.0`):
   ```bash
   git init
   git add .
   git commit -m "Initial commit: AI Manager with Android APK workflow"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
2. **Wait ~2–3 minutes** for the **Build & Release Android APK** GitHub Actions workflow to finish.
3. Open your GitHub repository's **Releases** page and download **`AI-Manager-*.apk`** (along with `SHA256SUMS.txt`).

### Optional: Signed Release APKs
By default, GitHub Actions builds an installable debug-signed APK with zero setup. To automatically build a Play-Store-ready signed release APK, add these four repository secrets under **Settings → Secrets and variables → Actions**:
- `ANDROID_KEYSTORE_BASE64` — Base64-encoded `.keystore` / `.jks` file
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

### Connecting the Android APK to Your Backend Server
When running inside the installed Android APK, open **Settings → Backend Server URL** (or set repository variable `VITE_API_BASE_URL` before building) to connect the app to your deployed AI Manager Express server URL.

## Local Development
```bash
npm install
npm run dev
```