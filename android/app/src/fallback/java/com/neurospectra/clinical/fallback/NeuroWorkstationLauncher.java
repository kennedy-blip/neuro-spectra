package com.neurospectra.clinical.fallback;

import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * NeuroWorkstationLauncher bridges the packaged app to the deployed
 * workstation and to Android's own APK installer.
 *
 * The published app is intentionally thin: the clinical engines ship as the
 * Vercel-hosted WebGL2 workstation, and this launcher opens it in the system
 * browser or in a Custom Tab so the same code path is validated on device.
 */
@CapacitorPlugin(name = "NeuroWorkstationLauncher")
public class NeuroWorkstationLauncher extends Plugin {

    /** Production workstation URL, overridable from the JS layer. */
    public static final String DEFAULT_WORKSTATION_URL = "https://neuro-spectra.vercel.app/";

    @PluginMethod
    public void openWorkstation(PluginCall call) {
        String url = call.getString("url", DEFAULT_WORKSTATION_URL);
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        JSObject result = new JSObject();
        result.put("opened", true);
        result.put("url", url);
        call.resolve(result);
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        String path = call.getString("path", "");
        JSObject result = new JSObject();
        if (path == null || path.isEmpty()) {
            result.put("opened", false);
            result.put("reason", "no path supplied");
            call.resolve(result);
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(Uri.parse(path), "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        getContext().startActivity(intent);
        result.put("opened", true);
        result.put("path", path);
        call.resolve(result);
    }

    @PluginMethod
    public void getWorkstationUrl(PluginCall call) {
        JSObject result = new JSObject();
        result.put("url", DEFAULT_WORKSTATION_URL);
        call.resolve(result);
    }
}
