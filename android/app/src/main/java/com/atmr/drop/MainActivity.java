package com.atmr.drop;

import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.webkit.URLUtil;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private SendIntentPlugin sendIntentPlugin;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ApkInstallerPlugin.class);
        registerPlugin(SendIntentPlugin.class);
        registerPlugin(FileDownloaderPlugin.class);
        super.onCreate(savedInstanceState);

        sendIntentPlugin = (SendIntentPlugin) getBridge().getPlugin("SendIntent").getInstance();
        if (sendIntentPlugin != null) {
            sendIntentPlugin.handleSendIntent(getIntent());
        }

        // Enable webview downloads to trigger native Android DownloadManager or browser
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
                    try {
                        if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) {
                            if (android.os.Build.VERSION.SDK_INT <= android.os.Build.VERSION_CODES.P) {
                                if (checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                                    requestPermissions(new String[]{android.Manifest.permission.WRITE_EXTERNAL_STORAGE}, 1001);
                                }
                            }
                            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
                                if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 1002);
                                }
                            }

                            DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                            if (dm != null) {
                                String filename = URLUtil.guessFileName(url, contentDisposition, mimetype);
                                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                                req.setTitle(filename);
                                req.setDescription("Downloading file");
                                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
                                if (mimetype != null && !mimetype.isEmpty()) {
                                    req.setMimeType(mimetype);
                                }
                                dm.enqueue(req);
                                return;
                            }
                        }

                        // For non-blob URLs, fallback to ACTION_VIEW
                        if (url != null && !url.startsWith("blob:") && !url.startsWith("data:")) {
                            Intent downloadIntent = new Intent(Intent.ACTION_VIEW);
                            downloadIntent.setData(Uri.parse(url));
                            downloadIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(downloadIntent);
                        }
                    } catch (Exception ignored) {}
                });
            }
        } catch (Exception ignored) {}
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (sendIntentPlugin != null) {
            sendIntentPlugin.handleSendIntent(intent);
        }
    }
}
