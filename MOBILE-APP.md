# MoTech Energy mobile app (Android + iOS)

The app is a native shell (Capacitor) around the live dashboard at `https://dashboard.motechenergyembedded.com`,
so it has **every** dashboard feature and is updated whenever the dashboard is deployed. App name: **MoTech Energy**.
Package / bundle id: `com.motechenergyembedded.energy`. Icon: the MOTECH "ME" mark (`resources/`).

After signing in on the web dashboard, the user sees a **Get the App** button (menu + banner). It links to the latest
GitHub Release's `MOTECH-ENERGY.apk` (Android) and to the App Store / TestFlight link (iOS) once you set `VITE_IOS_APP_URL`.

## Android (direct download)
1. Create a signing key once (keep the file and passwords safe — you need the same key for every update):
   `keytool -genkeypair -v -keystore motech.keystore -alias motech -keyalg RSA -keysize 2048 -validity 10000`
2. Convert it: `base64 -w0 motech.keystore` (macOS: `base64 -i motech.keystore`).
3. GitHub repo -> Settings -> Secrets and variables -> Actions: add `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
   `ANDROID_KEY_ALIAS` (motech), `ANDROID_KEY_PASSWORD`.
4. Actions -> **Build Android app** -> Run workflow. It publishes a Release containing `MOTECH-ENERGY.apk`.
   (Without the secrets it still builds, debug-signed.)

## iOS (App Store / TestFlight)
Apple only allows installing iPhone apps through the App Store or TestFlight, and needs an Apple Developer Program
account (USD 99/year). Then add these secrets: `IOS_CERTIFICATE_P12_BASE64`, `IOS_CERTIFICATE_PASSWORD`,
`IOS_PROVISIONING_PROFILE_BASE64` (App Store profile for `com.motechenergyembedded.energy`), `IOS_TEAM_ID`,
`APPSTORE_API_KEY_ID`, `APPSTORE_API_ISSUER_ID`, `APPSTORE_API_PRIVATE_KEY`. Create the app record "MoTech Energy" in App
Store Connect, then run Actions -> **Build iOS app**. When it is on TestFlight/App Store, set the repository variable
`VITE_IOS_APP_URL` to its link in `pages.yml` and redeploy the dashboard.
Note: Apple reviewers can reject apps that are only a website in a frame; describe the native features (secure sign-in,
status bar/back handling, offline screen) and consider adding push notifications for alarms before submitting.

## Local development
`npm ci`, then `npx cap sync` and `npx cap open android` / `npx cap open ios` (iOS needs a Mac with Xcode).
Icons/splash are regenerated with `npx capacitor-assets generate` from `resources/`.
