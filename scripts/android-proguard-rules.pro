# Keep Tauri runtime and reflection entry points intact.
-keepattributes *Annotation*, Signature, InnerClasses, EnclosingMethod
-keep class app.tauri.** { *; }
-keepclassmembers public class * extends app.tauri.plugin.Plugin {
    public *;
}

# Keep BarcodeScanner plugin and CameraX dependencies intact in release builds.
-keep class app.tauri.barcodescanner.** { *; }
-dontwarn app.tauri.barcodescanner.**
-keep class androidx.camera.** { *; }
-dontwarn androidx.camera.**
-keep class androidx.lifecycle.** { *; }
-dontwarn androidx.lifecycle.**
-keep class com.google.common.util.concurrent.** { *; }

# Keep Google Play Services ML Kit barcode scanner and Barhopper native bridge.
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_barcode.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_barcode_common.** { *; }
-keep class com.google.android.gms.internal.mlkit_** { *; }
-keep class com.google.android.gms.vision.** { *; }
-keep class com.google.android.libraries.barhopper.** { *; }
-dontwarn com.google.mlkit.**
-dontwarn com.google.android.gms.vision.**
-dontwarn com.google.android.libraries.barhopper.**
-dontwarn android.hardware.camera2.**

# Keep Jackson/Parcelable models serialized across the Tauri plugin bridge.
-keep @app.tauri.annotation.InvokeArg public class * { *; }
-keepclassmembers enum * {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}
-keep class * implements android.os.Parcelable {
    public static final android.os.Parcelable$Creator *;
}
