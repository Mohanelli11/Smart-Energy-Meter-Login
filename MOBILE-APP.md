# MoTech Energy mobile app (Android + iOS)

The app is a native shell (Capacitor) around the live dashboard at `https://dashboard.motechenergyembedded.com`,
so it has **every** dashboard feature and is updated whenever the dashboard is deployed. App name: **MoTech Energy**.
Package / bundle id: `com.motechenergyembedded.energy`. Icon: the MOTECH "ME" mark (`resources/`).

After signing in on the web dashboard, the user sees a **Get the App** button (menu + banner). It links to the latest
GitHub Release's `MOTECH-ENERGY.apk` (Android) and to the App Store / TestFlight link (iOS) once you set `VITE_IOS_APP_URL`.

## Android (direct download)

### Why people were asked to uninstall
Android only updates an installed app in place when the new APK has the **same package name, the same signing key and a higher
version number**. If the key differs, the phone says "App not installed as package conflicts with an existing package" and the
only way out is to uninstall. Builds made without a signing key use a throw-away debug key that is different on every build,
so every update conflicted. The workflow now refuses to build without a key (unless you tick *allow_debug_signing*, which
you should not for real releases) and checks the new APK against the last published one.

### One-time setup
1. Create the signing key **once**: `tools/android/make-keystore.sh`. It prints what to store. Back up `motech.keystore` and the
   password somewhere safe (password manager plus an offline copy). If it is lost you can never update the app in place again,
   and GitHub secrets cannot be read back. Never commit it.
2. GitHub repo -> Settings -> Secrets and variables -> Actions: add `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
   `ANDROID_KEY_ALIAS` (motech), `ANDROID_KEY_PASSWORD`.
3. Actions -> **Build Android app** -> Run workflow. It publishes a Release containing `MOTECH-ENERGY.apk` (tag `app-v1.0.N`,
   version number N goes up with every run).

### The one last uninstall
Phones that have an app built with the old debug key must uninstall it **once** and install the first properly signed build.
(The workflow prints a warning when it sees that.) After that, every update installs over the top.

### Updating from inside the app
The app checks the project's GitHub Releases (every 6 hours and when it opens). When a newer `app-v...` release exists, a banner
appears: **Update now** downloads it, verifies it (checksum, same app, newer version, same signing key) and opens Android's install
screen. The first time, Android asks the user to allow MoTech Energy to install updates; that is a normal one-time switch.
If the key ever did differ, the app says so in plain words instead of showing Android's generic error. Changes to the dashboard
itself need no app update at all, because the app loads the live dashboard.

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
