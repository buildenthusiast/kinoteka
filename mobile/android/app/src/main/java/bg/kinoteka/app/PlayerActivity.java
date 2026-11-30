package bg.kinoteka.app;

import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.PlayerView;

import java.util.HashMap;
import java.util.Map;

// Вграденият плейър на Android (ExoPlayer) — за потоци, които WebView не пуска:
// MPEG-TS, HLS с кодеци/контейнери, които hls.js не поддържа, потоци с нужни заглавки и др.
@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
public class PlayerActivity extends AppCompatActivity {
    private ExoPlayer player;
    private boolean failed = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat ic = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        ic.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        ic.hide(WindowInsetsCompat.Type.systemBars());

        Intent in = getIntent();
        String url = in.getStringExtra("url");
        String title = in.getStringExtra("title");
        boolean hls = in.getBooleanExtra("hls", false);
        long startMs = in.getLongExtra("startMs", 0);
        Map<String, String> headers = new HashMap<>();
        Bundle hb = in.getBundleExtra("headers");
        if (hb != null) for (String k : hb.keySet()) { String v = hb.getString(k); if (v != null && !v.isEmpty()) headers.put(k, v); }

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        PlayerView view = new PlayerView(this);
        view.setKeepScreenOn(true);
        root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        TextView tv = new TextView(this);
        tv.setText(title == null ? "" : title);
        tv.setTextColor(Color.WHITE);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        tv.setShadowLayer(4, 0, 1, Color.BLACK);
        int pad = Math.round(16 * getResources().getDisplayMetrics().density);
        tv.setPadding(pad * 2, pad, pad * 2, pad);
        root.addView(tv, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.START));
        setContentView(root);
        view.setControllerVisibilityListener((PlayerView.ControllerVisibilityListener) visibility -> tv.setVisibility(visibility));

        if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) { fail("Невалиден адрес."); return; }

        String ua = null;
        for (Map.Entry<String, String> e : headers.entrySet()) if (e.getKey().equalsIgnoreCase("User-Agent")) ua = e.getValue();
        Map<String, String> rest = new HashMap<>(headers);
        rest.keySet().removeIf(k -> k.equalsIgnoreCase("User-Agent"));
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setUserAgent(ua != null ? ua : (MainActivity.defaultUa != null ? MainActivity.defaultUa : Net.CHROME_UA))
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(15000)
                .setReadTimeoutMs(20000)
                .setDefaultRequestProperties(rest);
        DefaultMediaSourceFactory msf = new DefaultMediaSourceFactory(new DefaultDataSource.Factory(this, http));
        // FFmpeg аудио декодерите се ползват, когато телефонът няма свой за дадения звук
        DefaultRenderersFactory rf = new DefaultRenderersFactory(this)
                .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
                .setEnableDecoderFallback(true);
        // по-голям буфер: до 90 с напред, но най-много 48 MB в паметта (иначе слабите телефони сриват)
        DefaultLoadControl lc = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(30000, 90000, 2500, 6000)
                .setTargetBufferBytes(48 * 1024 * 1024)
                .setPrioritizeTimeOverSizeThresholds(false)
                .build();
        player = new ExoPlayer.Builder(this, rf).setMediaSourceFactory(msf).setLoadControl(lc).build();
        view.setPlayer(player);
        MediaItem.Builder mb = new MediaItem.Builder().setUri(Uri.parse(url))
                // на живо: 30 с зад края на потока, за да има какво да се буферира
                .setLiveConfiguration(new MediaItem.LiveConfiguration.Builder().setTargetOffsetMs(30000).setMinOffsetMs(15000).build());
        String low = url.toLowerCase();
        if (hls || low.contains(".m3u8") || low.contains(".m3u?") || low.endsWith(".m3u")) mb.setMimeType(MimeTypes.APPLICATION_M3U8);
        else if (low.contains(".mpd")) mb.setMimeType(MimeTypes.APPLICATION_MPD);
        player.setMediaItem(mb.build(), startMs > 0 ? startMs : 0);
        player.addListener(new Player.Listener() {
            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
                // плейлиста с грешен тип — пробваме веднъж без подсказка
                if (error.errorCode == PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED || error.errorCode == PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED) {
                    if (!retried) {
                        retried = true;
                        player.setMediaItem(MediaItem.fromUri(Uri.parse(url)));
                        player.prepare();
                        player.play();
                        return;
                    }
                }
                String code = error.getErrorCodeName().replace("ERROR_CODE_", "").toLowerCase().replace('_', ' ');
                boolean badStatus = error.errorCode == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS;
                fail(badStatus ? "Сървърът отказа потока (" + code + ")." : "Вграденият плейър също не може да го пусне (" + code + ").");
            }
        });
        player.prepare();
        player.play();
    }

    private boolean retried = false;

    private void fail(String msg) {
        if (failed) return;
        failed = true;
        Intent r = new Intent();
        r.putExtra("error", msg);
        setResult(RESULT_OK, r);
        finish();
    }

    @Override
    public void onBackPressed() {
        long pos = player != null ? player.getCurrentPosition() : 0;
        Intent r = new Intent();
        r.putExtra("positionMs", pos);
        setResult(RESULT_OK, r);
        super.onBackPressed();
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (player != null) player.pause();
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (player != null && !failed) player.play();
    }

    @Override
    protected void onDestroy() {
        if (player != null) { player.release(); player = null; }
        super.onDestroy();
    }
}
