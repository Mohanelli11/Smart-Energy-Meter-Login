package com.motechenergyembedded.energy;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * In-app updates for the directly distributed APK.
 *
 * Android only installs an update over an existing app when the new APK has the same package name, the same
 * signing certificate and a higher versionCode. Anything else is shown to the user as "App not installed as
 * package conflicts with an existing package", and the only way out is to uninstall. This plugin checks all
 * three BEFORE it hands the file to the system installer, so the user gets a clear message instead.
 *
 * Where updates come from is fixed here (the GitHub Releases of this project). The web page can only ask
 * "is there an update?" and "install it"; it can never supply a URL, so a compromised page cannot make the
 * app download an arbitrary file. Android's own installer still refuses an APK signed with a different key.
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {
    private static final String RELEASES_API =
            "https://api.github.com/repos/Mohanelli11/Smart-Energy-Meter-Login/releases?per_page=20";
    private static final String ASSET_NAME = "MOTECH-ENERGY.apk";
    private static final String TAG_PREFIX = "app-v";

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean(false);

    private static final class Release {
        int versionCode;
        String versionName;
        String url;
        String sha256; // may be null
        long size;
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        try {
            PackageInfo pi = installedInfo();
            JSObject r = new JSObject();
            r.put("versionCode", versionCodeOf(pi));
            r.put("versionName", pi.versionName == null ? "" : pi.versionName);
            r.put("canInstallPackages", canInstall());
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Could not read the installed version.", "info_failed", e);
        }
    }

    @PluginMethod
    public void checkForUpdate(final PluginCall call) {
        io.execute(() -> {
            try {
                PackageInfo pi = installedInfo();
                long installed = versionCodeOf(pi);
                Release latest = findLatestRelease();
                JSObject r = new JSObject();
                r.put("installedVersionCode", installed);
                r.put("installedVersionName", pi.versionName == null ? "" : pi.versionName);
                if (latest == null) {
                    r.put("updateAvailable", false);
                } else {
                    r.put("updateAvailable", latest.versionCode > installed);
                    r.put("latestVersionCode", latest.versionCode);
                    r.put("latestVersionName", latest.versionName);
                    r.put("sizeBytes", latest.size);
                }
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Could not check for updates. " + e.getMessage(), "check_failed", e);
            }
        });
    }

    @PluginMethod
    public void installUpdate(final PluginCall call) {
        if (!canInstall()) {
            // Android 8+: the user must allow this app to install other apps. Take them to the exact setting.
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
            } catch (Exception ignored) {
                // The message below still tells the user what to do.
            }
            call.reject("Allow MoTech Energy to install updates in the screen that just opened, then tap Update again.",
                    "needs_permission");
            return;
        }
        if (!busy.compareAndSet(false, true)) {
            call.reject("An update is already downloading.", "busy");
            return;
        }
        io.execute(() -> {
            try {
                PackageInfo pi = installedInfo();
                Release latest = findLatestRelease();
                if (latest == null || latest.versionCode <= versionCodeOf(pi)) {
                    call.reject("This app is already up to date.", "up_to_date");
                    return;
                }
                File apk = download(latest);
                String problem = checkCompatible(apk, pi);
                if (problem != null) {
                    // Delete a file the system installer would reject anyway.
                    //noinspection ResultOfMethodCallIgnored
                    apk.delete();
                    call.reject(problem, "incompatible");
                    return;
                }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                JSObject r = new JSObject();
                r.put("versionName", latest.versionName);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Update failed: " + e.getMessage(), "install_failed", e);
            } finally {
                busy.set(false);
            }
        });
    }

    // ---- helpers -------------------------------------------------------------------------------------------

    private PackageInfo installedInfo() throws Exception {
        PackageManager pm = getContext().getPackageManager();
        String pkg = getContext().getPackageName();
        if (Build.VERSION.SDK_INT >= 28) return pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
        return pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
    }

    @SuppressWarnings("deprecation")
    private static long versionCodeOf(PackageInfo pi) {
        return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
    }

    private boolean canInstall() {
        return Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls();
    }

    private static String get(String urlStr) throws Exception {
        HttpURLConnection c = open(urlStr);
        try {
            if (c.getResponseCode() != 200) throw new Exception("server answered " + c.getResponseCode());
            try (InputStream in = c.getInputStream()) {
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                return out.toString("UTF-8");
            }
        } finally {
            c.disconnect();
        }
    }

    private static HttpURLConnection open(String urlStr) throws Exception {
        URL url = new URL(urlStr);
        if (!"https".equals(url.getProtocol())) throw new Exception("refusing a non-HTTPS address");
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setRequestProperty("Accept", "application/vnd.github+json");
        c.setRequestProperty("User-Agent", "MoTechEnergyApp");
        return c;
    }

    /** Newest published (not draft, not pre-release) release tagged app-vX.Y.N that carries the APK. */
    private Release findLatestRelease() throws Exception {
        JSONArray all = new JSONArray(get(RELEASES_API));
        Release best = null;
        for (int i = 0; i < all.length(); i++) {
            JSONObject rel = all.getJSONObject(i);
            if (rel.optBoolean("draft") || rel.optBoolean("prerelease")) continue;
            String tag = rel.optString("tag_name", "");
            if (!tag.startsWith(TAG_PREFIX)) continue;
            int dot = tag.lastIndexOf('.');
            int code;
            try {
                code = Integer.parseInt(tag.substring(dot + 1));
            } catch (Exception e) {
                continue;
            }
            JSONArray assets = rel.optJSONArray("assets");
            if (assets == null) continue;
            for (int a = 0; a < assets.length(); a++) {
                JSONObject asset = assets.getJSONObject(a);
                if (!ASSET_NAME.equals(asset.optString("name"))) continue;
                if (best != null && code <= best.versionCode) continue;
                Release r = new Release();
                r.versionCode = code;
                r.versionName = tag.substring(TAG_PREFIX.length());
                r.url = asset.getString("browser_download_url");
                r.size = asset.optLong("size", 0);
                String digest = asset.optString("digest", "");
                r.sha256 = digest.startsWith("sha256:") ? digest.substring(7).toLowerCase(Locale.ROOT) : null;
                best = r;
            }
        }
        return best;
    }

    private File download(Release rel) throws Exception {
        File dir = new File(getContext().getCacheDir(), "updates");
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("cannot create the download folder");
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
            f.delete();
        File out = new File(dir, ASSET_NAME);

        HttpURLConnection c = open(rel.url);
        try {
            if (c.getResponseCode() != 200) throw new Exception("download answered " + c.getResponseCode());
            long total = c.getContentLengthLong() > 0 ? c.getContentLengthLong() : rel.size;
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            long done = 0;
            int lastPct = -1;
            try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(out)) {
                byte[] buf = new byte[32 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    sha.update(buf, 0, n);
                    done += n;
                    if (total > 0) {
                        int pct = (int) (done * 100 / total);
                        if (pct != lastPct) {
                            lastPct = pct;
                            JSObject p = new JSObject();
                            p.put("percent", Math.min(pct, 100));
                            notifyListeners("downloadProgress", p);
                        }
                    }
                }
            }
            if (rel.sha256 != null) {
                StringBuilder hex = new StringBuilder();
                for (byte b : sha.digest()) hex.append(String.format(Locale.ROOT, "%02x", b));
                if (!hex.toString().equals(rel.sha256)) {
                    //noinspection ResultOfMethodCallIgnored
                    out.delete();
                    throw new Exception("the downloaded file did not match its checksum");
                }
            }
            return out;
        } finally {
            c.disconnect();
        }
    }

    /** Null when Android will accept the APK as an in-place update; otherwise a message for the user. */
    private String checkCompatible(File apk, PackageInfo installed) {
        PackageManager pm = getContext().getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo downloaded = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (downloaded == null) return "The downloaded update file is not a valid app.";
        if (!getContext().getPackageName().equals(downloaded.packageName)) return "The downloaded file is a different app.";
        if (versionCodeOf(downloaded) <= versionCodeOf(installed)) return "The downloaded file is not newer than the installed app.";
        Set<String> have = certs(installed);
        Set<String> got = certs(downloaded);
        if (!have.isEmpty() && !got.isEmpty()) {
            boolean overlap = false;
            for (String s : got) if (have.contains(s)) overlap = true;
            if (!overlap) {
                return "This update was signed with a different key than the installed app, so Android cannot update it in place. "
                        + "Uninstall MoTech Energy once and install the new version; later updates will work from inside the app.";
            }
        }
        return null;
    }

    @SuppressWarnings("deprecation")
    private static Set<String> certs(PackageInfo pi) {
        Set<String> out = new HashSet<>();
        try {
            Signature[] sigs;
            if (Build.VERSION.SDK_INT >= 28) {
                SigningInfo si = pi.signingInfo;
                if (si == null) return out;
                sigs = si.hasMultipleSigners() ? si.getApkContentsSigners() : si.getSigningCertificateHistory();
            } else {
                sigs = pi.signatures;
            }
            if (sigs == null) return out;
            for (Signature s : sigs) {
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                StringBuilder hex = new StringBuilder();
                for (byte b : md.digest(s.toByteArray())) hex.append(String.format(Locale.ROOT, "%02x", b));
                out.add(hex.toString());
            }
        } catch (Exception ignored) {
            // An unreadable signature list is treated as unknown; the system installer has the final say.
        }
        return out;
    }
}
