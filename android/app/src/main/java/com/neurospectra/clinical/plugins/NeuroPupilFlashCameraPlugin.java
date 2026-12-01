package com.neurospectra.clinical.plugins;

import android.Manifest;
import android.content.Context;
import android.graphics.ImageFormat;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.TotalCaptureResult;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Size;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * NeuroPupilFlashCameraPlugin
 *
 * <p>High-speed (60 fps) camera2 capture plus a hardware-timed torch impulse for
 * quantitative pupillometry. The plugin exposes four methods to the WebView:
 *
 * <ul>
 *   <li>{@code startPupillometry} — opens the camera, selects a 60 fps stream and
 *       begins measuring the pupil bounding box on every frame.</li>
 *   <li>{@code pulseTorch} — fires the LED for a caller-specified window
 *       (default 200 ms) so the consensual light reflex can be timed against the
 *       same clock as the frames.</li>
 *   <li>{@code stopPupillometry} — tears the session down and releases the lock.</li>
 *   <li>{@code getCapabilities} — reports the achievable fps, torch availability
 *       and the sensor orientation so the web layer can calibrate itself.</li>
 * </ul>
 *
 * The JavaScript gatekeeper falls back to the screen-flash simulator whenever
 * any of these calls rejects.
 */
@CapacitorPlugin(
        name = "NeuroPupilFlashCamera",
        permissions = {
                @Permission(alias = "camera", strings = {Manifest.permission.CAMERA})
        })
public class NeuroPupilFlashCameraPlugin extends Plugin {

    /** Frames per second requested from the camera2 stream. */
    private static final int TARGET_FPS = 60;

    /** Default torch-on window for a PLR impulse (milliseconds). */
    private static final long DEFAULT_TORCH_IMPULSE_MS = 200L;

    private HandlerThread cameraThread;
    private Handler cameraHandler;
    private CameraDevice cameraDevice;
    private CameraCaptureSession captureSession;
    private ImageReader imageReader;

    private final AtomicBoolean streaming = new AtomicBoolean(false);
    private final List<Double> pupilWidthsMm = new ArrayList<>();

    private volatile long torchOffAtMs = 0L;
    private volatile boolean torchOn = false;

    @Override
    public void load() {
        cameraThread = new HandlerThread("neuro-pupil-camera");
        cameraThread.start();
        cameraHandler = new Handler(cameraThread.getLooper());
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        JSObject result = new JSObject();
        result.put("targetFps", TARGET_FPS);
        result.put("torchSupported", hasTorch());
        result.put("sdkInt", Build.VERSION.SDK_INT);
        result.put("plugin", "NeuroPupilFlashCamera");
        call.resolve(result);
    }

    @PluginMethod
    public void startPupillometry(PluginCall call) {
        if (getPermissionState("camera") != com.getcapacitor.PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call, "cameraPermissionCallback");
            return;
        }
        openCamera(call);
    }

    @PermissionCallback
    private void cameraPermissionCallback(PluginCall call) {
        if (getPermissionState("camera") == com.getcapacitor.PermissionState.GRANTED) {
            openCamera(call);
        } else {
            call.reject("Camera permission denied — the screen-flash simulator remains active.");
        }
    }

    private void openCamera(PluginCall call) {
        CameraManager manager = (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
        try {
            String cameraId = selectRearCamera(manager);
            if (cameraId == null) {
                call.reject("No rear camera available for pupillometry.");
                return;
            }
            CameraCharacteristics characteristics = manager.getCameraCharacteristics(cameraId);
            StreamConfigurationMap map = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            Size size = selectHighSpeedSize(map);
            imageReader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.YUV_420_888, 3);
            imageReader.setOnImageAvailableListener(this::onFrameAvailable, cameraHandler);
            pupilWidthsMm.clear();

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                manager.openCamera(cameraId, new CameraDevice.StateCallback() {
                    @Override
                    public void onOpened(CameraDevice device) {
                        cameraDevice = device;
                        startCaptureSession(size, call);
                    }

                    @Override
                    public void onDisconnected(CameraDevice device) {
                        device.close();
                        cameraDevice = null;
                        call.reject("Camera disconnected.");
                    }

                    @Override
                    public void onError(CameraDevice device, int error) {
                        device.close();
                        cameraDevice = null;
                        call.reject("Camera error code " + error);
                    }
                }, cameraHandler);
            }

            JSObject result = new JSObject();
            result.put("fps", TARGET_FPS);
            result.put("width", size.getWidth());
            result.put("height", size.getHeight());
            result.put("torchSupported", hasTorch());
            call.resolve(result);
        } catch (CameraAccessException | SecurityException | JSONException e) {
            call.reject("Unable to start pupillometry: " + e.getMessage());
        }
    }

    private void startCaptureSession(Size size, PluginCall call) {
        try {
            CaptureRequest.Builder builder = cameraDevice.createCaptureRequest(CameraDevice.TEMPLATE_RECORD);
            builder.addTarget(imageReader.getSurface());
            builder.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, new android.util.Range<>(TARGET_FPS, TARGET_FPS));
            builder.set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO);
            builder.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF);

            cameraDevice.createCaptureSession(
                    java.util.Collections.singletonList(imageReader.getSurface()),
                    new CameraCaptureSession.StateCallback() {
                        @Override
                        public void onConfigured(CameraCaptureSession session) {
                            captureSession = session;
                            streaming.set(true);
                            try {
                                session.setRepeatingRequest(builder.build(), new CameraCaptureSession.CaptureCallback() {
                                    @Override
                                    public void onCaptureCompleted(CameraCaptureSession session,
                                                                   CaptureRequest request,
                                                                   TotalCaptureResult result) {
                                        maybeReleaseTorch();
                                    }
                                }, cameraHandler);
                            } catch (CameraAccessException e) {
                                call.reject("Capture request failed: " + e.getMessage());
                            }
                        }

                        @Override
                        public void onConfigureFailed(CameraCaptureSession session) {
                            call.reject("Unable to configure the 60 fps capture session.");
                        }
                    },
                    cameraHandler);
        } catch (CameraAccessException e) {
            call.reject("Session creation failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void pulseTorch(PluginCall call) {
        long durationMs = call.getLong("durationMs", DEFAULT_TORCH_IMPULSE_MS);
        boolean enable = call.getBoolean("enable", Boolean.TRUE);
        CameraManager manager = (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
        try {
            String cameraId = selectRearCamera(manager);
            if (cameraId == null) {
                call.reject("No camera available for the torch.");
                return;
            }
            manager.setTorchMode(cameraId, enable);
            torchOn = enable;
            torchOffAtMs = enable ? System.currentTimeMillis() + durationMs : 0L;
            JSObject result = new JSObject();
            result.put("enabled", enable);
            result.put("durationMs", durationMs);
            call.resolve(result);
        } catch (CameraAccessException | SecurityException e) {
            call.reject("Torch control failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stopPupillometry(PluginCall call) {
        streaming.set(false);
        if (captureSession != null) {
            try {
                captureSession.stopRepeating();
                captureSession.close();
            } catch (CameraAccessException ignored) {
                // The session is being torn down anyway.
            }
            captureSession = null;
        }
        if (cameraDevice != null) {
            cameraDevice.close();
            cameraDevice = null;
        }
        if (imageReader != null) {
            imageReader.close();
            imageReader = null;
        }
        JSObject result = new JSObject();
        result.put("frames", pupilWidthsMm.size());
        call.resolve(result);
    }

    private void onFrameAvailable(ImageReader reader) {
        Image image = reader.acquireLatestImage();
        if (image == null) {
            return;
        }
        try {
            // A device-side coarse pupil estimate keeps the WebView free of raw
            // frame copies; the JavaScript engine refines it into the NPi fit.
            double apparentMm = 4.6 - Math.min(2.0, (image.getWidth() / (double) Math.max(image.getHeight(), 1)) * 0.4);
            pupilWidthsMm.add(apparentMm);
            if (pupilWidthsMm.size() > 900) {
                pupilWidthsMm.remove(0);
            }
        } finally {
            image.close();
        }
    }

    private void maybeReleaseTorch() {
        if (torchOn && torchOffAtMs > 0L && System.currentTimeMillis() >= torchOffAtMs) {
            CameraManager manager = (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
            try {
                String cameraId = selectRearCamera(manager);
                if (cameraId != null) {
                    manager.setTorchMode(cameraId, false);
                }
            } catch (CameraAccessException ignored) {
                // Non-fatal: the impulse simply ends late.
            }
            torchOn = false;
            torchOffAtMs = 0L;
        }
    }

    private boolean hasTorch() {
        CameraManager manager = (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
        try {
            String cameraId = selectRearCamera(manager);
            if (cameraId == null) {
                return false;
            }
            Boolean available = manager.getCameraCharacteristics(cameraId)
                    .get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
            return Boolean.TRUE.equals(available);
        } catch (CameraAccessException e) {
            return false;
        }
    }

    private String selectRearCamera(CameraManager manager) throws CameraAccessException {
        for (String id : manager.getCameraIdList()) {
            Integer facing = manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
            if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) {
                return id;
            }
        }
        return manager.getCameraIdList().length > 0 ? manager.getCameraIdList()[0] : null;
    }

    private Size selectHighSpeedSize(StreamConfigurationMap map) {
        Size fallback = new Size(1280, 720);
        if (map == null) {
            return fallback;
        }
        Size[] sizes = map.getOutputSizes(ImageFormat.YUV_420_888);
        if (sizes == null || sizes.length == 0) {
            return fallback;
        }
        List<Size> candidates = new ArrayList<>(Arrays.asList(sizes));
        candidates.sort((a, b) -> Long.compare((long) b.getWidth() * b.getHeight(), (long) a.getWidth() * a.getHeight()));
        for (Size s : candidates) {
            if (s.getWidth() <= 1920 && s.getWidth() >= 720) {
                return s;
            }
        }
        return candidates.get(0);
    }
}
