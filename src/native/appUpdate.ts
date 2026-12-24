import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

/** Result of asking the native side whether a newer app version has been published. */
export interface UpdateCheck {
  installedVersionCode: number;
  installedVersionName: string;
  updateAvailable: boolean;
  latestVersionCode?: number;
  latestVersionName?: string;
  sizeBytes?: number;
}

interface AppUpdatePlugin {
  checkForUpdate(): Promise<UpdateCheck>;
  installUpdate(): Promise<{ versionName: string }>;
  addListener(event: 'downloadProgress', cb: (e: { percent: number }) => void): Promise<PluginListenerHandle>;
}

/**
 * In-app updates exist only in the Android app. The native plugin decides where updates come from; this page
 * can only ask whether one exists and ask to install it.
 */
export const canSelfUpdate = (): boolean => {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('AppUpdate');
  } catch {
    return false;
  }
};

const plugin = () => registerPlugin<AppUpdatePlugin>('AppUpdate');

export const checkForUpdate = (): Promise<UpdateCheck> => plugin().checkForUpdate();
export const installUpdate = (): Promise<{ versionName: string }> => plugin().installUpdate();
export const onDownloadProgress = (cb: (percent: number) => void): Promise<PluginListenerHandle> =>
plugin().addListener('downloadProgress', (e) => cb(e.percent));

/** Plain-language text for an error code from the native plugin. */
export function describeUpdateError(err: unknown): string {
  const e = err as {code?: string;message?: string;} | undefined;
  switch (e?.code) {
    case 'needs_permission':
      return 'Allow MoTech Energy to install updates in the Android screen that opened, then tap Update again.';
    case 'busy':
      return 'The update is already downloading.';
    case 'up_to_date':
      return 'The app is already up to date.';
    default:
      return e?.message || 'The update could not be installed. Please try again.';
  }
}
