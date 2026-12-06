package bg.kinoteka.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import android.view.Window;
import android.view.WindowManager;

import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import androidx.activity.result.ActivityResult;
import android.os.Bundle;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "Kino")
public class KinoPlugin extends Plugin {
    private final ExecutorService pool = Executors.newFixedThreadPool(12);
    private volatile boolean downloading = false;

    private static Map<String, String> toMap(JSONObject o) {
        Map<String, String> m = new HashMap<>();
        if (o == null) return m;
        Iterator<String> it = o.keys();
        while (it.hasNext()) {
            String k = it.next();
            Object v = o.opt(k);
            if (v != null && v != JSONObject.NULL && !String.valueOf(v).isEmpty()) m.put(k, String.valueOf(v));
        }
        return m;
    }

    // HTTP заявка без CORS ограничения: { url, method, headers, body, timeout, maxBytes, follow } -> { status, url, headers, data(base64) }
    @PluginMethod
    public void request(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) { call.reject("bad url"); return; }
        String method = call.getString("method", "GET").toUpperCase();
        Map<String, String> headers = toMap(call.getObject("headers"));
        String body = call.getString("body");
        int timeout = call.getInt("timeout", 30000);
        int maxBytes = call.getInt("maxBytes", 64 * 1024 * 1024);
        boolean follow = call.getBoolean("follow", true);
        pool.execute(() -> {
            try {
                Net.Result r = Net.request(url, method, headers, body == null ? null : body.getBytes(StandardCharsets.UTF_8), timeout, maxBytes, follow);
                JSObject res = new JSObject();
                res.put("status", r.status);
                res.put("url", r.url);
                JSObject h = new JSObject();
                for (Map.Entry<String, String> e : r.headers.entrySet()) h.put(e.getKey(), e.getValue());
                res.put("headers", h);
                res.put("truncated", r.truncated);
                res.put("data", Base64.encodeToString(r.body, Base64.NO_WRAP));
                call.resolve(res);
            } catch (Exception e) {
                String m = e.getMessage();
                call.reject(e instanceof java.net.SocketTimeoutException ? "timeout" : (m == null ? e.getClass().getSimpleName() : m));
            }
        });
    }

    // заглавки за текущия поток (World TV / онлайн видео): { headers: { Referer, User-Agent } }
    @PluginMethod
    public void setStreamHeaders(PluginCall call) {
        StreamHeaders.set(toMap(call.getObject("headers")));
        call.resolve();
    }

    @PluginMethod
    public void appInfo(PluginCall call) {
        JSObject r = new JSObject();
        try {
            Context ctx = getContext();
            PackageInfo p = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            r.put("version", p.versionName);
            r.put("build", Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode);
        } catch (Exception e) { r.put("version", "0"); }
        r.put("sdk", Build.VERSION.SDK_INT);
        r.put("store", BuildConfig.SELF_UPDATE ? "github" : "play");
        r.put("insetTop", MainActivity.insetTop);
        r.put("insetBottom", MainActivity.insetBottom);
        call.resolve(r);
    }

    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) { call.reject("bad url"); return; }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) { call.reject(String.valueOf(e.getMessage())); }
    }

    // цял екран: скрива лентите на системата и завърта хоризонтално
    @PluginMethod
    public void setFullscreen(PluginCall call) {
        boolean on = call.getBoolean("on", false);
        getActivity().runOnUiThread(() -> {
            Window w = getActivity().getWindow();
            WindowInsetsControllerCompat ic = WindowCompat.getInsetsController(w, w.getDecorView());
            if (on) {
                ic.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                ic.hide(WindowInsetsCompat.Type.systemBars());
                getActivity().setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            } else {
                ic.show(WindowInsetsCompat.Type.systemBars());
                getActivity().setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            }
            call.resolve();
        });
    }

    // екранът да не загасва, докато върви видео
    @PluginMethod
    public void keepAwake(PluginCall call) {
        boolean on = call.getBoolean("on", false);
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }

    // радиото да свири и при загасен екран: услуга с известие
    @PluginMethod
    public void playback(PluginCall call) {
        boolean on = call.getBoolean("on", false);
        Context ctx = getContext();
        Intent i = new Intent(ctx, PlaybackService.class);
        try {
            if (on) {
                i.putExtra("title", call.getString("title", getContext().getString(R.string.app_name)));
                i.putExtra("text", call.getString("text", ""));
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i); else ctx.startService(i);
            } else ctx.stopService(i);
            call.resolve();
        } catch (Exception e) { call.reject(String.valueOf(e.getMessage())); }
    }

    // ---- радио в родния плейър (RadioService) ----
    // Плейърът (Media3) и сесията се пипат само от главната нишка; методите на плъгина вървят в отделна нишка.
    private static final android.os.Handler MAIN = new android.os.Handler(android.os.Looper.getMainLooper());
    private static void onMain(Runnable r) { if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) r.run(); else MAIN.post(r); }

    private RadioService.Listener radioListener;

    @Override
    public void load() {
        RadioService.listener = radioListener = (state, slug, detail) -> {
            JSObject o = new JSObject();
            o.put("state", state);
            o.put("slug", slug);
            o.put("detail", detail);
            notifyListeners("radio", o, true);
        };
    }

    @Override
    protected void handleOnDestroy() {
        if (RadioService.listener == radioListener) RadioService.listener = null;
        super.handleOnDestroy();
    }

    @PluginMethod
    public void radioPlay(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) { call.reject("bad url"); return; }
        String title = call.getString("title", "Радио"), slug = call.getString("slug", "");
        RadioService s = RadioService.instance;
        if (s != null) { onMain(() -> s.play(url, title, slug)); call.resolve(); return; }
        Context ctx = getContext();
        Intent i = new Intent(ctx, RadioService.class).setAction(RadioService.ACTION_PLAY)
                .putExtra("url", url).putExtra("title", title).putExtra("slug", slug);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i); else ctx.startService(i);
            call.resolve();
        } catch (Exception e) { call.reject(String.valueOf(e.getMessage())); }
    }

    @PluginMethod
    public void radioStop(PluginCall call) {
        RadioService s = RadioService.instance;
        if (s != null) onMain(() -> s.stopRadio(false));
        call.resolve();
    }

    @PluginMethod
    public void radioVolume(PluginCall call) {
        float v = Math.max(0f, Math.min(1f, call.getFloat("volume", 1f)));
        RadioService s = RadioService.instance;
        if (s != null) onMain(() -> s.setVolume(v)); else RadioService.volume = v;
        call.resolve();
    }

    // списъкът с радиата за колата, будилника и „следваща станция“: { stations:[{slug,name,logo,streams}], favs:[slug] }
    @PluginMethod
    public void radioCatalog(PluginCall call) {
        String json = call.getData().toString();
        RadioService s = RadioService.instance;
        if (s != null) onMain(() -> s.setCatalog(json)); else new RadioCatalog(getContext()).save(json);
        call.resolve();
    }

    // будилник: { on, hour, minute, days (битове: 0 = пн … 6 = нд; 0 = веднъж), slug, title } -> { next }
    @PluginMethod
    public void alarmSet(PluginCall call) {
        AlarmScheduler.save(getContext(), call.getBoolean("on", false), call.getInt("hour", 7), call.getInt("minute", 0),
                call.getInt("days", 0), call.getString("slug"), call.getString("title"));
        alarmGet(call);
    }

    @PluginMethod
    public void alarmGet(PluginCall call) {
        android.content.SharedPreferences p = AlarmScheduler.prefs(getContext());
        JSObject o = new JSObject();
        o.put("on", p.getBoolean("on", false));
        o.put("hour", p.getInt("h", 7));
        o.put("minute", p.getInt("m", 0));
        o.put("days", p.getInt("days", 31));
        o.put("slug", p.getString("slug", null));
        o.put("next", AlarmScheduler.next(getContext()));
        android.app.AlarmManager am = (android.app.AlarmManager) getContext().getSystemService(Context.ALARM_SERVICE);
        o.put("exact", Build.VERSION.SDK_INT < 31 || (am != null && am.canScheduleExactAlarms()));
        call.resolve(o);
    }

    // Отваря настройката „Будилници и напомняния“, за да звъни будилникът точно (нужно в Play версията).
    @PluginMethod
    public void alarmExactSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                Intent i = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + getContext().getPackageName()))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
            } catch (Exception ignored) { }
        }
        call.resolve();
    }

    @PluginMethod
    public void radioState(PluginCall call) {
        JSObject o = new JSObject();
        o.put("playing", RadioService.isPlaying());
        o.put("slug", RadioService.currentSlug());
        o.put("song", RadioService.currentSong());
        call.resolve(o);
    }

    @PluginMethod
    public void requestNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getContext().checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            getActivity().requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 7101);
        }
        call.resolve();
    }

    // вграденият плейър (ExoPlayer): { url, title, headers, hls, startMs } -> { error? , positionMs }
    @PluginMethod
    public void playNative(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) { call.reject("bad url"); return; }
        Intent i = new Intent(getContext(), PlayerActivity.class);
        i.putExtra("url", url);
        i.putExtra("title", call.getString("title", ""));
        i.putExtra("hls", call.getBoolean("hls", false));
        Double start = call.getDouble("startMs");
        i.putExtra("startMs", start == null ? 0L : start.longValue());
        Bundle hb = new Bundle();
        for (Map.Entry<String, String> e : toMap(call.getObject("headers")).entrySet()) hb.putString(e.getKey(), e.getValue());
        i.putExtra("headers", hb);
        startActivityForResult(call, i, "playNativeResult");
    }

    @ActivityCallback
    private void playNativeResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject r = new JSObject();
        Intent d = result.getData();
        if (d != null) {
            String err = d.getStringExtra("error");
            if (err != null) r.put("error", err);
            r.put("positionMs", d.getLongExtra("positionMs", 0));
        }
        call.resolve(r);
    }

    // обновяване: тегли APK от GitHub Releases и отваря инсталатора на Android
    @PluginMethod
    public void installApk(PluginCall call) {
        if (!BuildConfig.SELF_UPDATE) { call.reject("Обновява се през Google Play"); return; }
        String url = call.getString("url");
        if (url == null || !url.startsWith("https://")) { call.reject("bad url"); return; }
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= 26 && !ctx.getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()));
                s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(s);
            } catch (Exception ignored) { }
            JSObject r = new JSObject();
            r.put("needPermission", true);
            call.resolve(r);
            return;
        }
        if (downloading) { call.reject("Обновлението вече се тегли."); return; }
        downloading = true;
        pool.execute(() -> {
            HttpURLConnection c = null;
            try {
                File dir = new File(ctx.getCacheDir(), "update");
                dir.mkdirs();
                File f = new File(dir, "kinoteka.apk");
                Map<String, String> h = new HashMap<>();
                h.put("Accept", "application/octet-stream");
                c = Net.open(url, "GET", h, null, 30000, true);
                if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
                long total = c.getContentLengthLong(), got = 0, lastPct = -1;
                try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(f)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        got += n;
                        long pct = total > 0 ? got * 100 / total : -1;
                        if (pct != lastPct) {
                            lastPct = pct;
                            JSObject p = new JSObject();
                            p.put("pct", pct);
                            p.put("bytes", got);
                            notifyListeners("updateProgress", p);
                        }
                    }
                }
                Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", f);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
                call.resolve(new JSObject());
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            } finally {
                downloading = false;
                if (c != null) c.disconnect();
            }
        });
    }
}
