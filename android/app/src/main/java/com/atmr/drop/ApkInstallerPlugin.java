package com.atmr.drop;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.List;

@CapacitorPlugin(name = "ApkInstaller")
public class ApkInstallerPlugin extends Plugin {

    private static final String APK_FILE_NAME = "atmr-drop-update.apk";

    @PluginMethod
    public void canRequestPackageInstalls(PluginCall call) {
        JSObject ret = new JSObject();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            boolean canInstall = getContext().getPackageManager().canRequestPackageInstalls();
            ret.put("canInstall", canInstall);
        } else {
            ret.put("canInstall", true);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (getActivity() != null) {
                    getActivity().startActivity(intent);
                } else {
                    getContext().startActivity(intent);
                }
            }
            JSObject ret = new JSObject();
            ret.put("success", true);
            call.resolve(ret);
        } catch (Exception e) {
            try {
                Intent fallback = new Intent(Settings.ACTION_SECURITY_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (getActivity() != null) {
                    getActivity().startActivity(fallback);
                } else {
                    getContext().startActivity(fallback);
                }
                JSObject ret = new JSObject();
                ret.put("success", true);
                call.resolve(ret);
            } catch (Exception ex) {
                call.reject("Could not open settings: " + ex.getMessage(), ex);
            }
        }
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String downloadUrl = call.getString("url");
        String expectedSha256 = call.getString("sha256", "");
        if (downloadUrl == null || downloadUrl.isEmpty()) {
            call.reject("Download URL is required");
            return;
        }

        Context context = getContext();

        // 1. Pre-check install permission on Android 8.0+
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            boolean canInstall = context.getPackageManager().canRequestPackageInstalls();
            if (!canInstall) {
                // Open unknown sources setting for ATMR Drop
                try {
                    Intent settingsIntent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                    settingsIntent.setData(Uri.parse("package:" + context.getPackageName()));
                    settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    if (getActivity() != null) {
                        getActivity().startActivity(settingsIntent);
                    } else {
                        context.startActivity(settingsIntent);
                    }
                } catch (Exception ignored) {}

                call.reject("PERMISSION_REQUIRED: Please enable 'Allow from this source' in Settings, then tap Update again.");
                return;
            }
        }

        // 2. Download APK in background thread
        new Thread(() -> {
            HttpURLConnection conn = null;
            InputStream is = null;
            FileOutputStream fos = null;
            try {
                URL url = new URL(downloadUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setRequestProperty("User-Agent", "atmr-drop-android-updater");
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(60000);
                conn.setInstanceFollowRedirects(true);
                conn.connect();

                int responseCode = conn.getResponseCode();
                if (responseCode != HttpURLConnection.HTTP_OK) {
                    call.reject("Server returned HTTP " + responseCode);
                    return;
                }

                int fileLength = conn.getContentLength();

                // ALWAYS use internal cache directory: immune to Android 11+ scoped storage isolation!
                File cacheDir = context.getCacheDir();
                File apkFile = new File(cacheDir, APK_FILE_NAME);
                if (apkFile.exists()) {
                    apkFile.delete();
                }

                is = conn.getInputStream();
                fos = new FileOutputStream(apkFile);
                MessageDigest digest = MessageDigest.getInstance("SHA-256");

                byte[] buffer = new byte[16384];
                long total = 0;
                int count;
                long lastProgressTime = 0;

                while ((count = is.read(buffer)) != -1) {
                    total += count;
                    digest.update(buffer, 0, count);
                    fos.write(buffer, 0, count);

                    long now = System.currentTimeMillis();
                    if (fileLength > 0 && (now - lastProgressTime > 100 || total == fileLength)) {
                        lastProgressTime = now;
                        int percent = (int) ((total * 100) / fileLength);
                        JSObject progressData = new JSObject();
                        progressData.put("percent", Math.min(100, percent));
                        progressData.put("loaded", total);
                        progressData.put("total", fileLength);
                        notifyListeners("downloadProgress", progressData);
                    }
                }

                fos.flush();
                fos.close();
                is.close();
                conn.disconnect();

                // Verify APK integrity when server provides SHA-256
                if (expectedSha256 != null && !expectedSha256.trim().isEmpty()) {
                    byte[] hashBytes = digest.digest();
                    StringBuilder sb = new StringBuilder(hashBytes.length * 2);
                    for (byte b : hashBytes) {
                        sb.append(String.format("%02x", b));
                    }
                    String actualHex = sb.toString();
                    if (!actualHex.equalsIgnoreCase(expectedSha256.trim())) {
                        apkFile.delete();
                        call.reject("CHECKSUM_MISMATCH: Downloaded APK integrity check failed.");
                        return;
                    }
                }

                // 3. Launch Package Installer on UI thread
                launchInstaller(context, apkFile, call);

            } catch (Exception e) {
                call.reject("Download and install failed: " + e.getMessage(), e);
            } finally {
                try {
                    if (fos != null) fos.close();
                    if (is != null) is.close();
                    if (conn != null) conn.disconnect();
                } catch (Exception ignored) {}
            }
        }).start();
    }

    @PluginMethod
    public void installDownloadedApk(PluginCall call) {
        Context context = getContext();
        File apkFile = new File(context.getCacheDir(), APK_FILE_NAME);
        if (!apkFile.exists() || apkFile.length() == 0) {
            call.reject("No downloaded APK found in cache. Please download first.");
            return;
        }

        launchInstaller(context, apkFile, call);
    }

    private void launchInstaller(Context context, File apkFile, PluginCall call) {
        try {
            Uri apkUri;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                apkUri = FileProvider.getUriForFile(
                    context,
                    context.getPackageName() + ".fileprovider",
                    apkFile
                );
            } else {
                apkUri = Uri.fromFile(apkFile);
            }

            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);

            // Grant explicit URI read permission to all matching activities (crucial for Samsung/MIUI/AOSP)
            List<ResolveInfo> resInfoList = context.getPackageManager().queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY);
            for (ResolveInfo resolveInfo : resInfoList) {
                String packageName = resolveInfo.activityInfo.packageName;
                context.grantUriPermission(packageName, apkUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            }

            // Execute on UI thread using Activity context to prevent BAL_BLOCK (Background Activity Launch restrictions)
            if (getActivity() != null) {
                getActivity().runOnUiThread(() -> {
                    try {
                        getActivity().startActivity(intent);
                        JSObject ret = new JSObject();
                        ret.put("success", true);
                        ret.put("path", apkFile.getAbsolutePath());
                        call.resolve(ret);
                    } catch (Exception e) {
                        call.reject("Failed to launch package installer: " + e.getMessage(), e);
                    }
                });
            } else {
                context.startActivity(intent);
                JSObject ret = new JSObject();
                ret.put("success", true);
                ret.put("path", apkFile.getAbsolutePath());
                call.resolve(ret);
            }
        } catch (Exception e) {
            call.reject("Failed to prepare installation: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        String base64Data = call.getString("base64");
        try {
            Context context = getContext();
            File cacheDir = context.getCacheDir();
            File apkFile = new File(cacheDir, APK_FILE_NAME);

            if (base64Data != null && !base64Data.isEmpty()) {
                byte[] apkBytes = Base64.decode(base64Data, Base64.DEFAULT);
                if (apkFile.exists()) {
                    apkFile.delete();
                }
                FileOutputStream fos = new FileOutputStream(apkFile);
                fos.write(apkBytes);
                fos.flush();
                fos.close();
            } else {
                call.reject("No APK base64 data provided");
                return;
            }

            launchInstaller(context, apkFile, call);
        } catch (Exception e) {
            call.reject("Install failed: " + e.getMessage(), e);
        }
    }
}
