package com.atmr.drop;

import android.Manifest;
import android.app.DownloadManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.MimeTypeMap;

import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.net.URLConnection;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(
    name = "FileDownloader",
    permissions = {
        @Permission(
            alias = "storage",
            strings = {
                Manifest.permission.READ_EXTERNAL_STORAGE,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            }
        ),
        @Permission(
            alias = "notifications",
            strings = {
                Manifest.permission.POST_NOTIFICATIONS
            }
        ),
        @Permission(
            alias = "microphone",
            strings = {
                Manifest.permission.RECORD_AUDIO
            }
        )
    }
)
public class FileDownloaderPlugin extends Plugin {

    private static final String CHANNEL_ID = "atmr_drop_downloads_channel";

    @PluginMethod
    public void requestFilePermissions(PluginCall call) {
        List<String> aliases = new ArrayList<>();
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.Q) {
            if (getPermissionState("storage") != PermissionState.GRANTED) {
                aliases.add("storage");
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (getPermissionState("notifications") != PermissionState.GRANTED) {
                aliases.add("notifications");
            }
        }

        if (aliases.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }

        requestPermissionForAliases(aliases.toArray(new String[0]), call, "permissionResultCallback");
    }

    @PermissionCallback
    private void permissionResultCallback(PluginCall call) {
        JSObject ret = new JSObject();
        boolean storageGranted = Build.VERSION.SDK_INT > Build.VERSION_CODES.Q || getPermissionState("storage") == PermissionState.GRANTED;
        boolean notifyGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState("notifications") == PermissionState.GRANTED;
        ret.put("granted", storageGranted);
        ret.put("storage", storageGranted);
        ret.put("notifications", notifyGranted);
        call.resolve(ret);
    }

    @PluginMethod
    public void checkFilePermissions(PluginCall call) {
        JSObject ret = new JSObject();
        boolean hasStorage = true;
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.Q) {
            hasStorage = getPermissionState("storage") == PermissionState.GRANTED;
        }
        boolean hasNotify = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            hasNotify = getPermissionState("notifications") == PermissionState.GRANTED;
        }
        ret.put("storage", hasStorage ? "granted" : "prompt");
        ret.put("notifications", hasNotify ? "granted" : "prompt");
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestMicrophonePermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("microphone", call, "micPermissionCallback");
    }

    @PermissionCallback
    private void micPermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("microphone") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("success", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not open settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void saveFile(PluginCall call) {
        String base64Data = call.getString("data");
        if (base64Data == null || base64Data.trim().isEmpty()) {
            call.reject("Data payload is required");
            return;
        }

        // On Android <= 10, ask for storage permission if not yet granted
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.Q && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "saveFileCallback");
            return;
        }

        doSaveFile(call);
    }

    @PermissionCallback
    private void saveFileCallback(PluginCall call) {
        // Proceed with saving even if storage permission wasn't explicitly granted;
        // MediaStore or internal external files fallback will handle it without crashing.
        doSaveFile(call);
    }

    private void doSaveFile(PluginCall call) {
        new Thread(() -> {
            try {
                String filename = call.getString("filename");
                if (filename == null || filename.trim().isEmpty()) {
                    filename = "download_" + System.currentTimeMillis();
                }
                filename = sanitizeFilename(filename);

                String base64Data = call.getString("data");
                if (base64Data == null || base64Data.trim().isEmpty()) {
                    call.reject("Data is required");
                    return;
                }
                if (base64Data.contains(",")) {
                    base64Data = base64Data.substring(base64Data.indexOf(",") + 1);
                }

                byte[] bytes = Base64.decode(base64Data.trim(), Base64.DEFAULT);

                String mimeType = call.getString("mimeType");
                if (mimeType == null || mimeType.trim().isEmpty() || mimeType.equals("application/octet-stream")) {
                    mimeType = getMimeType(filename);
                }

                Context context = getContext();
                Uri fileUri = null;
                String savedPath = null;

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    try {
                        ContentResolver resolver = context.getContentResolver();
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
                        values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                        values.put(MediaStore.Downloads.IS_PENDING, 1);

                        Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
                        fileUri = resolver.insert(collection, values);

                        if (fileUri != null) {
                            try (OutputStream os = resolver.openOutputStream(fileUri)) {
                                if (os != null) {
                                    os.write(bytes);
                                    os.flush();
                                }
                            }
                            values.clear();
                            values.put(MediaStore.Downloads.IS_PENDING, 0);
                            resolver.update(fileUri, values, null, null);
                            savedPath = Environment.DIRECTORY_DOWNLOADS + "/" + filename;
                        }
                    } catch (Exception fallbackEx) {
                        fileUri = null;
                    }
                }

                if (fileUri == null) {
                    try {
                        File downloadDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                        if (!downloadDir.exists()) {
                            downloadDir.mkdirs();
                        }

                        File targetFile = getUniqueFile(downloadDir, filename);
                        try (FileOutputStream fos = new FileOutputStream(targetFile)) {
                            fos.write(bytes);
                            fos.flush();
                        }

                        savedPath = targetFile.getAbsolutePath();
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                            try {
                                fileUri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", targetFile);
                            } catch (Exception ex) {
                                fileUri = Uri.fromFile(targetFile);
                            }
                        } else {
                            fileUri = Uri.fromFile(targetFile);
                        }

                        MediaScannerConnection.scanFile(
                            context,
                            new String[]{targetFile.getAbsolutePath()},
                            new String[]{mimeType},
                            null
                        );
                    } catch (Exception pubEx) {
                        // Resilient fallback to app-specific external files directory (never fails with EACCES)
                        File appDir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                        if (appDir == null) {
                            appDir = context.getFilesDir();
                        }
                        if (!appDir.exists()) {
                            appDir.mkdirs();
                        }
                        File fallbackFile = getUniqueFile(appDir, filename);
                        try (FileOutputStream fos = new FileOutputStream(fallbackFile)) {
                            fos.write(bytes);
                            fos.flush();
                        }
                        savedPath = fallbackFile.getAbsolutePath();
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                            try {
                                fileUri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", fallbackFile);
                            } catch (Exception ex) {
                                fileUri = Uri.fromFile(fallbackFile);
                            }
                        } else {
                            fileUri = Uri.fromFile(fallbackFile);
                        }
                    }
                }

                final Uri finalUri = fileUri;
                final String finalFilename = filename;
                final String finalMime = mimeType;
                final String finalPath = savedPath;

                showDownloadCompleteNotification(finalFilename, finalUri, finalMime);

                JSObject ret = new JSObject();
                ret.put("success", true);
                ret.put("filename", finalFilename);
                ret.put("path", finalPath);
                if (finalUri != null) {
                    ret.put("uri", finalUri.toString());
                }

                call.resolve(ret);

            } catch (Exception e) {
                call.reject("Failed to save file: " + e.getMessage(), e);
            }
        }).start();
    }

    @PluginMethod
    public void downloadUrl(PluginCall call) {
        String fileUrl = call.getString("url");
        if (fileUrl == null || fileUrl.trim().isEmpty()) {
            call.reject("URL is required");
            return;
        }

        // Check storage permission on Android <= 10 (SDK <= 29)
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.Q && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "downloadUrlCallback");
            return;
        }

        doDownloadUrl(call);
    }

    @PermissionCallback
    private void downloadUrlCallback(PluginCall call) {
        // Proceed with downloadUrl even if storage permission wasn't explicitly granted
        doDownloadUrl(call);
    }

    private void doDownloadUrl(PluginCall call) {
        try {
            String fileUrl = call.getString("url");
            String filename = call.getString("filename");
            if (filename == null || filename.trim().isEmpty()) {
                filename = "download_" + System.currentTimeMillis();
            }
            filename = sanitizeFilename(filename);

            String mimeType = call.getString("mimeType");
            if (mimeType == null || mimeType.trim().isEmpty() || mimeType.equals("application/octet-stream")) {
                mimeType = getMimeType(filename);
            }

            Context context = getContext();
            DownloadManager downloadManager = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
            if (downloadManager == null) {
                call.reject("DownloadManager is not available on this device");
                return;
            }

            Uri downloadUri = Uri.parse(fileUrl);
            DownloadManager.Request request = new DownloadManager.Request(downloadUri);
            request.setTitle(filename);
            request.setDescription("Downloading " + filename);
            request.setAllowedOverMetered(true);
            request.setAllowedOverRoaming(true);
            JSObject headers = call.getObject("headers");
            if (headers != null) {
                java.util.Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String val = headers.getString(key);
                    if (val != null) {
                        request.addRequestHeader(key, val);
                    }
                }
            }
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
            if (mimeType != null && !mimeType.isEmpty()) {
                request.setMimeType(mimeType);
            }

            // Request notifications on Android 13+ if not granted
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (getPermissionState("notifications") != PermissionState.GRANTED) {
                    requestPermissionForAlias("notifications", call, "notifyPermissionCallback");
                }
            }

            long downloadId = downloadManager.enqueue(request);

            JSObject ret = new JSObject();
            ret.put("success", true);
            ret.put("downloadId", downloadId);
            ret.put("filename", filename);
            ret.put("path", Environment.DIRECTORY_DOWNLOADS + "/" + filename);
            call.resolve(ret);

        } catch (Exception e) {
            call.reject("Download failed: " + e.getMessage(), e);
        }
    }

    @PermissionCallback
    private void notifyPermissionCallback(PluginCall call) {
        // Handled silently
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String path = call.getString("path");
        String uriStr = call.getString("uri");
        String mimeType = call.getString("mimeType", "*/*");

        try {
            Context context = getContext();
            Uri contentUri = null;

            if (uriStr != null && !uriStr.isEmpty()) {
                contentUri = Uri.parse(uriStr);
            } else if (path != null && !path.isEmpty()) {
                File f = new File(path);
                if (f.exists()) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                        contentUri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", f);
                    } else {
                        contentUri = Uri.fromFile(f);
                    }
                }
            }

            if (contentUri != null) {
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(contentUri, mimeType);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);

                JSObject ret = new JSObject();
                ret.put("success", true);
                call.resolve(ret);
            } else {
                call.reject("File not found or cannot be resolved");
            }
        } catch (Exception e) {
            call.reject("Failed to open file: " + e.getMessage(), e);
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "File Downloads",
                NotificationManager.IMPORTANCE_DEFAULT
            );
            channel.setDescription("Notifications when dropped files finish downloading");
            NotificationManager nm = getContext().getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private void showDownloadCompleteNotification(String filename, Uri fileUri, String mimeType) {
        try {
            Context context = getContext();
            createNotificationChannel();

            Intent viewIntent = new Intent(Intent.ACTION_VIEW);
            if (fileUri != null) {
                viewIntent.setDataAndType(fileUri, (mimeType != null && !mimeType.isEmpty()) ? mimeType : "*/*");
                viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            }

            PendingIntent pendingIntent = PendingIntent.getActivity(
                context,
                (int) System.currentTimeMillis(),
                viewIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0)
            );

            NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("Download complete")
                .setContentText(filename)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT);

            NotificationManagerCompat nmc = NotificationManagerCompat.from(context);
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                ActivityCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
                nmc.notify((int) System.currentTimeMillis(), builder.build());
            }
        } catch (Exception ignored) {}
    }

    private File getUniqueFile(File dir, String filename) {
        File file = new File(dir, filename);
        if (!file.exists()) return file;

        String baseName = filename;
        String extension = "";
        int dotIndex = filename.lastIndexOf('.');
        if (dotIndex > 0) {
            baseName = filename.substring(0, dotIndex);
            extension = filename.substring(dotIndex);
        }

        int count = 1;
        while (file.exists()) {
            file = new File(dir, baseName + " (" + count + ")" + extension);
            count++;
        }
        return file;
    }

    private String sanitizeFilename(String filename) {
        if (filename == null) return "download_" + System.currentTimeMillis();
        String sanitized = filename.replaceAll("[/\\\\:*?\"<>|]", "_").trim();
        if (sanitized.isEmpty()) {
            sanitized = "download_" + System.currentTimeMillis();
        }
        return sanitized;
    }

    private String getMimeType(String filename) {
        if (filename == null) return "application/octet-stream";
        String ext = "";
        int dotIndex = filename.lastIndexOf('.');
        if (dotIndex > 0) {
            ext = filename.substring(dotIndex + 1).toLowerCase();
        }
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        if (mime != null) return mime;
        String guessed = URLConnection.guessContentTypeFromName(filename);
        if (guessed != null) return guessed;
        return "application/octet-stream";
    }
}
