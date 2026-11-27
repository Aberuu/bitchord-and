# Keep BarcodeScanner JNI/plugin entry points and torch reflection hook intact.
-keepattributes *Annotation*, Signature, InnerClasses, EnclosingMethod
-keep class app.tauri.barcodescanner.** { *; }
-dontwarn app.tauri.barcodescanner.**
-keep class app.tauri.barcodescanner.BarcodeScannerPlugin {
    public static androidx.camera.core.Camera getActiveCamera();
}
-keep class androidx.camera.** { *; }
-dontwarn androidx.camera.**
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_barcode.** { *; }
-keep class com.google.android.gms.internal.mlkit_** { *; }
-keep class com.google.android.libraries.barhopper.** { *; }
-dontwarn com.google.mlkit.**
-dontwarn com.google.android.gms.vision.**
-dontwarn com.google.android.libraries.barhopper.**
