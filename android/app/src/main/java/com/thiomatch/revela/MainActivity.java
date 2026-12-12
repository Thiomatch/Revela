package com.thiomatch.revela;

import android.content.Intent;
import android.net.Uri;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static final String APP_LINK_HOST = "revela-nine.vercel.app";
    private static final String RADIO_PATH = "/radio";

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent == null) {
            return;
        }

        setIntent(intent);
        Uri appLink = intent.getData();
        if (
            appLink == null
                || !"https".equals(appLink.getScheme())
                || !APP_LINK_HOST.equals(appLink.getHost())
                || !RADIO_PATH.equals(appLink.getPath())
        ) {
            return;
        }

        Bridge bridge = getBridge();
        if (bridge == null) {
            return;
        }

        WebView webView = bridge.getWebView();
        if (webView != null) {
            webView.post(() -> webView.loadUrl(appLink.toString()));
        }
    }
}