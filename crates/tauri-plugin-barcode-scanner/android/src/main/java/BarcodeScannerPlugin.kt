// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

package app.tauri.barcodescanner

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import app.tauri.Logger
import app.tauri.PermissionState
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.common.util.concurrent.ListenableFuture
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.Collections

private const val PERMISSION_ALIAS_CAMERA = "camera"

@InvokeArg
class ScanOptions {
    var formats: Array<String>? = null
    var windowed: Boolean = false
    var cameraDirection: String? = null
}

@TauriPlugin(
    permissions = [
        Permission(strings = [Manifest.permission.CAMERA], alias = "camera")
    ]
)
class BarcodeScannerPlugin(private val activity: Activity) : Plugin(activity),
    ImageAnalysis.Analyzer {
    private lateinit var webView: WebView
    private var previewView: PreviewView? = null
    private var cameraProviderFuture: ListenableFuture<ProcessCameraProvider>? = null
    private var cameraProvider: ProcessCameraProvider? = null
    private var graphicOverlay: GraphicOverlay? = null
    private var camera: Camera? = null
        set(value) {
            field = value
            activeCamera = value
        }
    private var vibrator: Vibrator? = null

    private var scannerOptions: BarcodeScannerOptions? = null
    private var scanner: com.google.mlkit.vision.barcode.BarcodeScanner? = null

    private var requestPermissionResponse: JSObject? = null
    private var windowed = false

    private val supportedFormats = supportedFormats()

    @Volatile
    private var savedInvoke: Invoke? = null
    private var webViewBackground: Drawable? = null

    override fun load(webView: WebView) {
        super.load(webView)
        this.webView = webView
    }

    override fun onDestroy(activity: AppCompatActivity) {
        if (savedInvoke != null) {
            rejectPendingScan("cancelled")
        } else {
            destroy()
        }
        super.onDestroy(activity)
    }

    private fun supportedFormats(): Map<String, Int> {
        val map: MutableMap<String, Int> = HashMap()
        map["UPC_A"] = Barcode.FORMAT_UPC_A
        map["UPC_E"] = Barcode.FORMAT_UPC_E
        map["EAN_8"] = Barcode.FORMAT_EAN_8
        map["EAN_13"] = Barcode.FORMAT_EAN_13
        map["CODE_39"] = Barcode.FORMAT_CODE_39
        map["CODE_93"] = Barcode.FORMAT_CODE_93
        map["CODE_128"] = Barcode.FORMAT_CODE_128
        map["CODABAR"] = Barcode.FORMAT_CODABAR
        map["ITF"] = Barcode.FORMAT_ITF
        map["AZTEC"] = Barcode.FORMAT_AZTEC
        map["DATA_MATRIX"] = Barcode.FORMAT_DATA_MATRIX
        map["PDF_417"] = Barcode.FORMAT_PDF417
        map["QR_CODE"] = Barcode.FORMAT_QR_CODE
        return Collections.unmodifiableMap(map)
    }

    private fun hasCamera(): Boolean {
        return activity.packageManager
            .hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
    }

    private fun rejectPendingScan(message: String) {
        val pending = savedInvoke
        savedInvoke = null
        destroy()
        pending?.reject(message)
    }

    private fun startScannerSession(cameraDirection: String, windowed: Boolean, formats: List<Int>) {
        // Keep PreviewView, ML Kit client setup, and CameraX binding strictly inside UI-thread try/catch so device/Play Services errors reject cleanly rather than crashing the process.
        activity.runOnUiThread {
            try {
                if (!::webView.isInitialized) {
                    rejectPendingScan("Scanner view is not ready yet.")
                    return@runOnUiThread
                }
                val parent = webView.parent as? ViewGroup
                if (parent == null) {
                    rejectPendingScan("Could not attach camera preview to window.")
                    return@runOnUiThread
                }

                dismantleCameraInternal()

                // Use TextureView composition mode so transparent WebView overlays render reliably across Android GPUs.
                val previewView = PreviewView(activity).apply {
                    implementationMode = PreviewView.ImplementationMode.COMPATIBLE
                    layoutParams = FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                }
                this.previewView = previewView

                val graphicOverlay = GraphicOverlay(activity).apply {
                    layoutParams = FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                }
                this.graphicOverlay = graphicOverlay

                parent.addView(previewView)
                parent.addView(graphicOverlay)

                this.windowed = windowed
                if (windowed) {
                    webView.bringToFront()
                    webViewBackground = webView.background
                    webView.setBackgroundColor(Color.TRANSPARENT)
                }

                this.vibrator = try {
                    ContextCompat.getSystemService(activity, Vibrator::class.java)
                } catch (_: Throwable) {
                    null
                }

                val options = if (formats.isNotEmpty()) {
                    val primary = formats.first()
                    val extras = formats.drop(1).toIntArray()
                    BarcodeScannerOptions.Builder()
                        .setBarcodeFormats(primary, *extras)
                        .build()
                } else {
                    BarcodeScannerOptions.Builder()
                        .setBarcodeFormats(Barcode.FORMAT_ALL_FORMATS)
                        .build()
                }
                scannerOptions = options
                scanner = BarcodeScanning.getClient(options)

                val cameraProviderFuture = ProcessCameraProvider.getInstance(activity)
                this.cameraProviderFuture = cameraProviderFuture
                cameraProviderFuture.addListener(
                    {
                        try {
                            val provider = cameraProviderFuture.get()
                            if (savedInvoke == null) {
                                return@addListener
                            }
                            this.cameraProvider = provider
                            bindPreview(
                                provider,
                                if (cameraDirection == "front") CameraSelector.LENS_FACING_FRONT else CameraSelector.LENS_FACING_BACK
                            )
                        } catch (t: Throwable) {
                            rejectPendingScan(t.localizedMessage ?: t.toString())
                        }
                    },
                    ContextCompat.getMainExecutor(activity)
                )
            } catch (t: Throwable) {
                rejectPendingScan(t.localizedMessage ?: t.toString())
            }
        }
    }

    private fun bindPreview(cameraProvider: ProcessCameraProvider, preferredFacing: Int) {
        activity.runOnUiThread {
            try {
                val activePreview = previewView
                val lifecycleOwner = activity as? LifecycleOwner
                if (activePreview == null || lifecycleOwner == null || savedInvoke == null) {
                    rejectPendingScan("Camera preview container became unavailable.")
                    return@runOnUiThread
                }

                val preferredSelector = CameraSelector.Builder().requireLensFacing(preferredFacing).build()
                val fallbackFacing = if (preferredFacing == CameraSelector.LENS_FACING_BACK) {
                    CameraSelector.LENS_FACING_FRONT
                } else {
                    CameraSelector.LENS_FACING_BACK
                }
                val cameraSelector = when {
                    cameraProvider.hasCamera(preferredSelector) -> preferredSelector
                    cameraProvider.hasCamera(CameraSelector.Builder().requireLensFacing(fallbackFacing).build()) ->
                        CameraSelector.Builder().requireLensFacing(fallbackFacing).build()
                    else -> {
                        rejectPendingScan("No usable camera found on this device.")
                        return@runOnUiThread
                    }
                }

                cameraProvider.unbindAll()
                val preview = Preview.Builder().build().apply {
                    surfaceProvider = activePreview.surfaceProvider
                }
                val imageAnalysis = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                imageAnalysis.setAnalyzer(
                    ContextCompat.getMainExecutor(activity),
                    this
                )

                camera = cameraProvider.bindToLifecycle(
                    lifecycleOwner,
                    cameraSelector,
                    preview,
                    imageAnalysis
                )
            } catch (t: Throwable) {
                rejectPendingScan(t.localizedMessage ?: t.toString())
            }
        }
    }

    private fun dismantleCameraInternal() {
        try {
            cameraProvider?.unbindAll()
        } catch (_: Throwable) {
        }
        try {
            if (::webView.isInitialized) {
                val parent = webView.parent as? ViewGroup
                previewView?.let { parent?.removeView(it) }
                graphicOverlay?.let { parent?.removeView(it) }
            }
        } catch (_: Throwable) {
        }
        camera = null
        previewView = null
        graphicOverlay = null
        try {
            scanner?.close()
        } catch (_: Throwable) {
        }
        scanner = null
    }

    private fun getFormats(args: ScanOptions): List<Int> {
        val formats = ArrayList<Int>()
        for (format in args.formats ?: arrayOf()) {
            val targetedBarcodeFormat = supportedFormats[format]
            if (targetedBarcodeFormat != null) {
                formats.add(targetedBarcodeFormat)
            }
        }
        return formats
    }

    private fun destroy() {
        // Always restore WebView background and remove camera views on the Android UI thread because cancel() runs on the JNI bridge thread.
        activity.runOnUiThread {
            try {
                dismantleCameraInternal()
                if (windowed && ::webView.isInitialized) {
                    if (webViewBackground != null) {
                        webView.background = webViewBackground
                        webViewBackground = null
                    } else {
                        webView.setBackgroundColor(Color.WHITE)
                    }
                }
            } catch (_: Throwable) {
            }
        }
    }

    @SuppressLint("UnsafeOptInUsageError")
    override fun analyze(image: ImageProxy) {
        val pending = savedInvoke
        val activeScanner = scanner
        val mediaImage = image.image
        if (pending == null || activeScanner == null || mediaImage == null) {
            image.close()
            return
        }

        try {
            val inputImage =
                InputImage.fromMediaImage(mediaImage, image.imageInfo.rotationDegrees)
            activeScanner
                .process(inputImage)
                .addOnSuccessListener { barcodes ->
                    if (barcodes.isNotEmpty() && savedInvoke != null) {
                        val barcode = barcodes[0]
                        val bounds = barcode.boundingBox
                        val rawValue = barcode.rawValue ?: ""
                        val rawFormat = barcode.format
                        var format: String? = null

                        for (entry in supportedFormats.entries) {
                            if (entry.value == rawFormat) {
                                format = entry.key
                                break
                            }
                        }

                        val jsObject = JSObject()
                        jsObject.put("content", rawValue)
                        jsObject.put("format", format)
                        jsObject.put("bounds", bounds?.flattenToString())

                        val invokeToResolve = savedInvoke
                        savedInvoke = null
                        destroy()
                        invokeToResolve?.resolve(jsObject)
                    }
                }
                .addOnFailureListener { e ->
                    Logger.error(e.message ?: e.toString())
                }
                .addOnCompleteListener {
                    try {
                        image.close()
                    } catch (_: Throwable) {
                    }
                }
        } catch (_: Throwable) {
            try {
                image.close()
            } catch (_: Throwable) {
            }
        }
    }

    @Suppress("DEPRECATION")
    @Command
    fun vibrate(invoke: Invoke) {
        try {
            val vib = vibrator
            if (vib != null && vib.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vib.vibrate(
                        VibrationEffect.createOneShot(
                            50,
                            VibrationEffect.DEFAULT_AMPLITUDE
                        )
                    )
                } else {
                    vib.vibrate(50)
                }
            }
        } catch (_: Throwable) {
        }
        invoke.resolve()
    }

    @Command
    fun cancel(invoke: Invoke) {
        rejectPendingScan("cancelled")
        invoke.resolve()
    }

    @Command
    fun scan(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(ScanOptions::class.java)
            if (!hasCamera()) {
                invoke.reject("No camera hardware detected on this device.")
                return
            }
            if (getPermissionState(PERMISSION_ALIAS_CAMERA) != PermissionState.GRANTED) {
                invoke.reject("No permission to use camera. Grant camera access first.")
                return
            }
            if (savedInvoke != null) {
                rejectPendingScan("cancelled")
            }
            savedInvoke = invoke
            webViewBackground = null
            startScannerSession(args.cameraDirection ?: "back", args.windowed, getFormats(args))
        } catch (t: Throwable) {
            savedInvoke = null
            invoke.reject(t.localizedMessage ?: t.toString())
        }
    }

    @SuppressLint("ObsoleteSdkInt")
    @PermissionCallback
    fun cameraPermissionCallback(invoke: Invoke) {
        val response = requestPermissionResponse ?: JSObject()
        requestPermissionResponse = null

        val granted = getPermissionState(PERMISSION_ALIAS_CAMERA) === PermissionState.GRANTED
        if (granted) {
            response.put(PERMISSION_ALIAS_CAMERA, PermissionState.GRANTED)
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            response.put(PERMISSION_ALIAS_CAMERA, PermissionState.DENIED)
        } else {
            response.put(PERMISSION_ALIAS_CAMERA, PermissionState.GRANTED)
        }

        invoke.resolve(response)
    }

    @SuppressLint("ObsoleteSdkInt")
    @Command
    override fun requestPermissions(invoke: Invoke) {
        try {
            val response = JSObject()
            this.requestPermissionResponse = response
            if (getPermissionState(PERMISSION_ALIAS_CAMERA) === PermissionState.GRANTED) {
                response.put(PERMISSION_ALIAS_CAMERA, PermissionState.GRANTED)
                this.requestPermissionResponse = null
                invoke.resolve(response)
                return
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                requestPermissionForAlias(
                    PERMISSION_ALIAS_CAMERA,
                    invoke,
                    "cameraPermissionCallback"
                )
                return
            }
            response.put(PERMISSION_ALIAS_CAMERA, PermissionState.GRANTED)
            this.requestPermissionResponse = null
            invoke.resolve(response)
        } catch (t: Throwable) {
            this.requestPermissionResponse = null
            invoke.reject(t.localizedMessage ?: t.toString())
        }
    }

    @Command
    fun openAppSettings(invoke: Invoke) {
        try {
            val intent = Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", activity.packageName, null)
            )
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivityForResult(invoke, intent, "openSettingsResult")
        } catch (t: Throwable) {
            invoke.reject(t.localizedMessage ?: t.toString())
        }
    }

    @ActivityCallback
    private fun openSettingsResult(invoke: Invoke, result: ActivityResult) {
        invoke.resolve()
    }

    companion object {
        @Volatile
        private var activeCamera: Camera? = null

        /**
         * The camera bound by an active scan, or `null` when no scan is running.
         *
         * Looked up through reflection by the torch plugin (`app.tauri.torch`). Keep the name and signature stable.
         */
        @JvmStatic
        fun getActiveCamera(): Camera? = activeCamera
    }
}
