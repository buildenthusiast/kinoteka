# Правила за R8 (release).

# Номера на редовете в сривовете в Play Console.
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod
-renamesourcefileattribute SourceFile

# Capacitor и Cordova намират плъгините и методите им по име и анотации (рефлексия).
-keep class com.getcapacitor.** { *; }
-keep class org.apache.cordova.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin public class * { *; }
-keep public class * extends com.getcapacitor.Plugin { *; }

# Мостът между WebView и JavaScript.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# FFmpeg декодерът се зарежда по име (EXTENSION_RENDERER_MODE_ON) и има native методи.
-keep class androidx.media3.decoder.ffmpeg.** { *; }
