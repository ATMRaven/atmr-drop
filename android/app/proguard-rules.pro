# Capacitor & Custom Native Plugin ProGuard / R8 Keep Rules
-keepattributes *Annotation*,SourceFile,LineNumberTable
-keep class com.getcapacitor.** { *; }
-keep class com.atmr.drop.** { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod public void *(com.getcapacitor.PluginCall);
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
