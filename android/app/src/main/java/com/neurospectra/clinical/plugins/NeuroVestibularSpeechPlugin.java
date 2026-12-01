package com.neurospectra.clinical.plugins;

import android.Manifest;
import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * NeuroVestibularSpeechPlugin
 *
 * <p>Two sensor pipelines that the vestibular and stroke modules need and that
 * the WebView cannot reach with enough fidelity:
 *
 * <ul>
 *   <li>A 200 Hz rotation-vector (quaternion) and gyroscope stream driving the
 *       3D Epley/Lempert coach and vHIT gain calculation.</li>
 *   <li>An unprocessed 48 kHz mono PCM microphone stream for the /pa-ta-ka/
 *       diadochokinetic task, so syllable onsets and vowel formants are measured
 *       from raw audio instead of the browser's AGC-processed signal.</li>
 * </ul>
 *
 * Both pipelines degrade to {@code SIMULATOR ACTIVE} in the web layer when the
 * corresponding hardware or permission is absent.
 */
@CapacitorPlugin(
        name = "NeuroVestibularSpeech",
        permissions = {
                @Permission(alias = "microphone", strings = {Manifest.permission.RECORD_AUDIO})
        })
public class NeuroVestibularSpeechPlugin extends Plugin implements SensorEventListener {

    /** Sensor delivery rate in microseconds (5 000 µs = 200 Hz). */
    private static final int SENSOR_PERIOD_US = 5000;

    /** Required bio-acoustic sample rate (Hz). */
    private static final int SAMPLE_RATE = 48000;

    private SensorManager sensorManager;
    private Sensor rotationVector;
    private Sensor gyroscope;
    private Vibrator vibrator;

    private final AtomicBoolean imuRunning = new AtomicBoolean(false);
    private final AtomicBoolean recording = new AtomicBoolean(false);

    private AudioRecord audioRecord;
    private Thread captureThread;

    private volatile float[] lastQuaternion = new float[] {1f, 0f, 0f, 0f};
    private volatile float[] lastGyro = new float[] {0f, 0f, 0f};
    private volatile float lastAccuracy = 0f;

    @Override
    public void load() {
        Context ctx = getContext();
        sensorManager = (SensorManager) ctx.getSystemService(Context.SENSOR_SERVICE);
        rotationVector = sensorManager == null ? null : sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
        gyroscope = sensorManager == null ? null : sensorManager.getDefaultSensor(Sensor.TYPE_GYROSCOPE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = (VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            vibrator = vm == null ? null : vm.getDefaultVibrator();
        } else {
            vibrator = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
        }
    }

    @PluginMethod
    public void startImu(PluginCall call) {
        if (rotationVector == null) {
            call.reject("No rotation-vector sensor — the synthetic head trace stays active.");
            return;
        }
        sensorManager.registerListener(this, rotationVector, SENSOR_PERIOD_US);
        if (gyroscope != null) {
            sensorManager.registerListener(this, gyroscope, SENSOR_PERIOD_US);
        }
        imuRunning.set(true);
        JSObject result = new JSObject();
        result.put("rateHz", 1000000 / SENSOR_PERIOD_US);
        result.put("rotationVector", rotationVector != null);
        result.put("gyroscope", gyroscope != null);
        call.resolve(result);
    }

    @PluginMethod
    public void stopImu(PluginCall call) {
        if (sensorManager != null) {
            sensorManager.unregisterListener(this);
        }
        imuRunning.set(false);
        call.resolve(new JSObject().put("stopped", true));
    }

    @PluginMethod
    public void getImuSample(PluginCall call) {
        JSObject result = new JSObject();
        result.put("x", lastQuaternion[0]);
        result.put("y", lastQuaternion[1]);
        result.put("z", lastQuaternion[2]);
        result.put("w", lastQuaternion[3]);
        result.put("gyroX", lastGyro[0]);
        result.put("gyroY", lastGyro[1]);
        result.put("gyroZ", lastGyro[2]);
        result.put("accuracyDeg", lastAccuracy);
        result.put("running", imuRunning.get());
        call.resolve(result);
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event.sensor.getType() == Sensor.TYPE_ROTATION_VECTOR) {
            lastQuaternion = new float[] {event.values[3], event.values[0], event.values[1], event.values[2]};
            if (event.values.length > 4) {
                lastAccuracy = (float) Math.toDegrees(event.values[4]);
            }
        } else if (event.sensor.getType() == Sensor.TYPE_GYROSCOPE) {
            lastGyro = new float[] {event.values[0], event.values[1], event.values[2]};
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
        lastAccuracy = accuracy * 15f;
    }

    @PluginMethod
    public void startSpeechCapture(PluginCall call) {
        if (getPermissionState("microphone") != com.getcapacitor.PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
            return;
        }
        beginRecording(call);
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        if (getPermissionState("microphone") == com.getcapacitor.PermissionState.GRANTED) {
            beginRecording(call);
        } else {
            call.reject("Microphone permission denied — the synthesized /pa-ta-ka/ specimen stays active.");
        }
    }

    private void beginRecording(PluginCall call) {
        int minBuffer = AudioRecord.getMinBufferSize(
                SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (minBuffer <= 0) {
            call.reject("Device cannot provide a 48 kHz mono capture buffer.");
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            call.reject("Unprocessed capture requires Android 6.0 (API 23) or newer.");
            return;
        }
        audioRecord = new AudioRecord.Builder()
                .setAudioSource(MediaRecorder.AudioSource.UNPROCESSED)
                .setAudioFormat(new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(SAMPLE_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                        .build())
                .setBufferSizeInBytes(minBuffer * 2)
                .build();

        if (audioRecord.getState() != AudioRecord.STATE_INITIALIZED) {
            audioRecord.release();
            audioRecord = null;
            call.reject("UNPROCESSED source unavailable on this device — use the browser pipeline.");
            return;
        }

        recording.set(true);
        audioRecord.startRecording();
        captureThread = new Thread(() -> {
            short[] buffer = new short[minBuffer];
            while (recording.get()) {
                int read = audioRecord.read(buffer, 0, buffer.length);
                if (read > 0) {
                    publishLevel(buffer, read);
                }
            }
        }, "neuro-speech-capture");
        captureThread.start();

        JSObject result = new JSObject();
        result.put("sampleRate", SAMPLE_RATE);
        result.put("channels", 1);
        result.put("source", "UNPROCESSED");
        result.put("encoding", "PCM_16BIT");
        call.resolve(result);
    }

    /** Emit an RMS level so the WebView can render a live DDK amplitude meter. */
    private void publishLevel(short[] buffer, int read) {
        double sum = 0.0;
        for (int i = 0; i < read; i++) {
            double v = buffer[i] / 32768.0;
            sum += v * v;
        }
        double rms = Math.sqrt(sum / Math.max(read, 1));
        double db = rms > 0 ? 20.0 * Math.log10(rms) : -96.0;
        JSObject payload = new JSObject();
        payload.put("rms", rms);
        payload.put("db", Math.max(-96.0, db));
        payload.put("samples", read);
        notifyListeners("speechLevel", payload);
    }

    @PluginMethod
    public void stopSpeechCapture(PluginCall call) {
        recording.set(false);
        if (captureThread != null) {
            try {
                captureThread.join(400);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            captureThread = null;
        }
        if (audioRecord != null) {
            try {
                audioRecord.stop();
            } catch (IllegalStateException ignored) {
                // The recorder was already stopped.
            }
            audioRecord.release();
            audioRecord = null;
        }
        call.resolve(new JSObject().put("stopped", true));
    }

    @PluginMethod
    public void vibrate(PluginCall call) {
        if (vibrator == null || !vibrator.hasVibrator()) {
            call.reject("No haptic actuator on this device.");
            return;
        }
        int ms = call.getInt("durationMs", 40);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
        } else {
            vibrator.vibrate(ms);
        }
        call.resolve(new JSObject().put("vibratedMs", ms));
    }

    @Override
    protected void handleOnDestroy() {
        if (sensorManager != null) {
            sensorManager.unregisterListener(this);
        }
        recording.set(false);
        if (audioRecord != null) {
            audioRecord.release();
            audioRecord = null;
        }
        super.handleOnDestroy();
    }
}
