# Preserve Tauri Android runtime, JNI bridges, and PowlShaw native plugins under R8 minification
-keep class com.powlshaw.app.** { *; }
-keep class app.tauri.** { *; }
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod
-keepclassmembers class * {
    @app.tauri.annotation.Command <methods>;
    @app.tauri.annotation.ActivityCallback <methods>;
    @android.webkit.JavascriptInterface <methods>;
}
-keep @app.tauri.annotation.TauriPlugin class * { *; }
-keep @app.tauri.annotation.InvokeArg class * { *; }

# Android's Enum.getSharedConstants looks up values() reflectively.
-keepclassmembers enum * {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}
# PluginManager initializes Jackson features before the first JS invocation.
-keep interface com.fasterxml.jackson.databind.cfg.ConfigFeature { *; }
-keep enum * implements com.fasterxml.jackson.databind.cfg.ConfigFeature { *; }
-keep enum com.fasterxml.jackson.** { *; }
