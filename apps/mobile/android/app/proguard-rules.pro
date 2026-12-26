# R8 rules for the PowlShaw shell. R8 is off (`minifyEnabled false`): with these rules a release build has no
# R8 warnings or missing classes and keeps every reflective entry point, but no shrunk build has run on a device yet.
# To try it, set in the release build type:
#   minifyEnabled true, shrinkResources true, getDefaultProguardFile('proguard-android-optimize.txt')
# and check on a device: cold start and splash, sign-in persistence, sharing and image copy, the offline center,
# back gesture, status bar and keyboard.
#
# Capacitor's own consumer rules already cover the bridge. The rules below state what this app relies on, so an
# upstream change cannot silently drop it.

-keepattributes RuntimeVisibleAnnotations,AnnotationDefault,Signature,InnerClasses,EnclosingMethod
# Readable crash reports without exposing file names.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Plugins are looked up by class name (assets/capacitor.plugins.json) and called by method name.
-keep @com.getcapacitor.annotation.CapacitorPlugin public class * {
    public <init>();
    @com.getcapacitor.PluginMethod public <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}
-keep class com.powlshaw.app.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
