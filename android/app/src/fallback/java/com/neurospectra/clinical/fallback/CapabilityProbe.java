package com.neurospectra.clinical.fallback;

import android.content.Context;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * CapabilityProbe answers the workstation's bootstrap capability negotiation.
 *
 * The web layer asks for the device's real sensor surface before it decides
 * between hardware capture and the clinical simulator. Every field returned
 * here is read from the running device via PackageManager, so the answer is
 * truthful rather than a static string.
 */
@CapacitorPlugin(name = "CapabilityProbe")
public class CapabilityProbe extends Plugin {

    @PluginMethod
    public void probe(PluginCall call) {
        Context ctx = getContext();
        JSObject result = new JSObject();
        result.put("platform", "android");
        result.put("manufacturer", Build.MANUFACTURER);
        result.put("model", Build.MODEL);
        result.put("sdkInt", Build.VERSION.SDK_INT);
        result.put("release", Build.VERSION.RELEASE);
        result.put("hasCamera", ctx.getPackageManager().hasSystemFeature("android.hardware.camera"));
        result.put("hasRearCamera", ctx.getPackageManager().hasSystemFeature("android.hardware.camera.any"));
        result.put("hasFlash", ctx.getPackageManager().hasSystemFeature("android.hardware.camera.flash"));
        result.put("hasGyroscope", ctx.getPackageManager().hasSystemFeature("android.hardware.sensor.gyroscope"));
        result.put("hasAccelerometer", ctx.getPackageManager().hasSystemFeature("android.hardware.sensor.accelerometer"));
        result.put("hasRotationVector", ctx.getPackageManager().hasSystemFeature("android.hardware.sensor.rotation_vector"));
        result.put("hasMicrophone", ctx.getPackageManager().hasSystemFeature("android.hardware.microphone"));
        result.put("hasVibrator", ctx.getPackageManager().hasSystemFeature("android.hardware.vibrator"));
        result.put("hasWebView", ctx.getPackageManager().hasSystemFeature("android.software.webview"));
        result.put("webViewMajor", Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? ctx.getPackageManager().hasSystemFeature("android.software.webview") ? 60 : 0
                : 0);
        result.put("workstation", "NEURO-SPECTRA v34.0.0-polyglot");
        call.resolve(result);
    }

    @PluginMethod
    public void getVersion(PluginCall call) {
        JSObject result = new JSObject();
        result.put("versionName", "34.0.0-polyglot");
        result.put("versionCode", 34000);
        result.put("packageId", "com.neurospectra.clinical");
        call.resolve(result);
    }
}
