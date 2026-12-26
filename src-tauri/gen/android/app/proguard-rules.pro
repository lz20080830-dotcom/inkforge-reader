# 保留 Tauri v2 与 WebView JS 桥接类及方法，避免 Release R8 混淆破坏运行时调用
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keep class app.tauri.** { *; }
-keep interface app.tauri.** { *; }
-keep class com.inkforge.reader.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
