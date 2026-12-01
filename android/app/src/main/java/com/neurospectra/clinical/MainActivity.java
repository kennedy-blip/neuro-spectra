package com.neurospectra.clinical;

import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;
import com.neurospectra.clinical.fallback.CapabilityProbe;
import com.neurospectra.clinical.fallback.NeuroWorkstationLauncher;
import com.neurospectra.clinical.plugins.NeuroPupilFlashCameraPlugin;
import com.neurospectra.clinical.plugins.NeuroVestibularSpeechPlugin;

/**
 * NEURO-SPECTRA clinical workstation activity.
 *
 * Registers the two hardware plugins (camera2 + IMU/audio) and the two
 * application plugins (capability probe + workstation launcher) before the
 * Capacitor bridge starts, so `Capacitor.Plugins.NeuroPupilFlashCamera` and the
 * rest are resolvable from the very first frame.
 */
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NeuroPupilFlashCameraPlugin.class);
        registerPlugin(NeuroVestibularSpeechPlugin.class);
        registerPlugin(CapabilityProbe.class);
        registerPlugin(NeuroWorkstationLauncher.class);
        super.onCreate(savedInstanceState);

        WebView webView = getBridge().getWebView();
        if (webView != null) {
            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setGeolocationEnabled(false);
            settings.setSupportZoom(false);
            settings.setTextZoom(100);
        }
    }

    @Override
    public void onBackPressed() {
        WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }
}
