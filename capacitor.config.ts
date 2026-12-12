import type { CapacitorConfig } from '@capacitor/cli';

/**
 * MOTECH ENERGY mobile app (Android + iOS).
 *
 * The app is a native shell around the live dashboard, so every feature of the web dashboard is in
 * the app and stays in step with it: a dashboard update reaches every phone without a new install.
 * The dashboard and the auth API are on the same site (motechenergyembedded.com), so the
 * httpOnly sign-in cookies work exactly as they do in a browser.
 */
const config: CapacitorConfig = {
  appId: 'com.motechenergyembedded.energy',
  appName: 'MOTECH ENERGY',
  webDir: 'www', // only the offline fallback page lives here
  server: {
    url: 'https://dashboard.motechenergyembedded.com',
    cleartext: false,
    allowNavigation: ['dashboard.motechenergyembedded.com', 'api.motechenergyembedded.com'],
    errorPath: 'offline.html'
  },
  ios: { contentInset: 'never', backgroundColor: '#060d18', limitsNavigationsToAppBoundDomains: false },
  android: { backgroundColor: '#060d18', allowMixedContent: false },
  plugins: {
    SplashScreen: { launchShowDuration: 1200, backgroundColor: '#060d18', showSpinner: false, launchAutoHide: true },
    StatusBar: { style: 'DARK', backgroundColor: '#060d18', overlaysWebView: false }
  }
};

export default config;
