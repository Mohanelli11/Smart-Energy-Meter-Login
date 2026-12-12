import { APP_DOWNLOADS, isNativeApp } from '../native/platform';

/** Download page for the MOTECH ENERGY mobile app. Only reachable after signing in. */
export function GetTheApp() {
  const native = isNativeApp();
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const onIos = /iPhone|iPad|iPod/i.test(ua);
  return (
    <div className="max-w-3xl mx-auto">
      <div className="bg-white rounded-xl shadow-sm p-5 sm:p-8">
        <div className="flex items-center gap-4">
          <img src="/icon-192.png" alt="MOTECH ENERGY app icon" className="w-20 h-20 rounded-2xl shadow" />
          <div>
            <h2 className="text-xl sm:text-2xl font-bold text-gray-800">{APP_DOWNLOADS.name}</h2>
            <p className="text-gray-600">The full MOTECH dashboard on your phone: meters, payments, reports, maps and AI insights.</p>
          </div>
        </div>

        {native ? (
          <p className="mt-6 rounded-lg bg-green-50 text-green-800 p-4">You are already using the MOTECH ENERGY app.</p>
        ) : (
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <div className={`rounded-lg border p-4 ${onIos ? '' : 'border-green-500'}`}>
              <h3 className="font-semibold text-gray-800">Android</h3>
              <p className="text-sm text-gray-600 mt-1">Download the app (APK), open it, and allow “Install unknown apps” for your browser if asked.</p>
              <a
                href={APP_DOWNLOADS.androidApk}
                className="mt-3 inline-flex min-h-[44px] items-center justify-center w-full rounded-lg bg-green-600 px-4 text-white font-semibold hover:bg-green-700"
                rel="noopener">
                Download for Android
              </a>
            </div>
            <div className={`rounded-lg border p-4 ${onIos ? 'border-green-500' : ''}`}>
              <h3 className="font-semibold text-gray-800">iPhone &amp; iPad</h3>
              {APP_DOWNLOADS.ios ? (
                <>
                  <p className="text-sm text-gray-600 mt-1">Install from the App Store / TestFlight.</p>
                  <a
                    href={APP_DOWNLOADS.ios}
                    className="mt-3 inline-flex min-h-[44px] items-center justify-center w-full rounded-lg bg-blue-600 px-4 text-white font-semibold hover:bg-blue-700"
                    rel="noopener">
                    Get it for iOS
                  </a>
                </>
              ) : (
                <p className="text-sm text-gray-600 mt-1">
                  The iOS app is being prepared for the App Store. Meanwhile, open this dashboard in Safari, tap Share, then
                  “Add to Home Screen”.
                </p>
              )}
            </div>
          </div>
        )}
        <p className="mt-6 text-xs text-gray-500">Sign in to the app with the same account you use on the web dashboard.</p>
      </div>
    </div>
  );
}
