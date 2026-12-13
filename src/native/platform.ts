import { Capacitor } from '@capacitor/core';

/** True when running inside the MoTech Energy Android/iOS app (not in a browser). */
export const isNativeApp = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

/** Where the signed-in user can get the app. Override per deployment with VITE_* variables. */
export const APP_DOWNLOADS = {
  name: 'MoTech Energy',
  androidApk:
    import.meta.env.VITE_ANDROID_APK_URL ||
    'https://github.com/Mohanelli11/smart-energy-meter-login/releases/latest/download/MOTECH-ENERGY.apk',
  // App Store / TestFlight link. Empty until the iOS app is published.
  ios: (import.meta.env.VITE_IOS_APP_URL as string | undefined) || ''
};

/**
 * Native-only setup: dark status bar that does not cover the page, Android back button that walks
 * back through the dashboard (and exits only from the first screen), and external links opening in
 * the system browser instead of replacing the dashboard.
 */
export async function initNative(): Promise<void> {
  if (!isNativeApp()) return;
  document.documentElement.classList.add('native-app');
  try {
    const [{ StatusBar, Style }, { App }, { SplashScreen }] = await Promise.all([
      import('@capacitor/status-bar'),
      import('@capacitor/app'),
      import('@capacitor/splash-screen')
    ]);
    if (Capacitor.getPlatform() === 'android') {
      await StatusBar.setBackgroundColor({ color: '#060d18' });
    }
    await StatusBar.setStyle({ style: Style.Dark });
    App.addListener('backButton', ({ canGoBack }) => {
      if (canGoBack) window.history.back();
      else void App.exitApp();
    });
    await SplashScreen.hide();
  } catch {
    /* a missing native plugin must never stop the dashboard from loading */
  }
}
