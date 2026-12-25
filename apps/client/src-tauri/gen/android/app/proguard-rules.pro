# Preserve Tauri Android runtime, JNI bridges, and PowlShaw native plugins under R8 minification
-keep class com.powlshaw.app.** { *; }
-keep class app.tauri.** { *; }
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod
-keepclassmembers class * {
    @app.tauri.annotation.Command <methods>;
    @android.webkit.JavascriptInterface <methods>;
}
