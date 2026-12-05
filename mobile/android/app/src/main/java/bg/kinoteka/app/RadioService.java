package bg.kinoteka.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Metadata;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.extractor.metadata.icy.IcyInfo;
import androidx.media3.session.LibraryResult;
import androidx.media3.session.MediaLibraryService;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaStyleNotificationHelper;

import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

// Радиото на телефона свири тук, а не в страницата: продължава при заключен екран,
// спира за телефонен разговор и продължава след него, а при прекъсната връзка
// само се свързва отново, докато потребителят не го спре.
// Освен това: бутони на заключения екран/слушалките, будилник с радио и Android Auto (списък с радиата).
@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
public class RadioService extends MediaLibraryService {
    static final String ACTION_PLAY = "bg.kinoteka.radio.PLAY";
    static final String ACTION_STOP = "bg.kinoteka.radio.STOP";
    static final String ACTION_TOGGLE = "bg.kinoteka.radio.TOGGLE";
    static final String ACTION_NEXT = "bg.kinoteka.radio.NEXT";
    static final String ACTION_ALARM = "bg.kinoteka.radio.ALARM";
    private static final String CH = "radio";
    private static final int NOTE_ID = 2;

    interface Listener { void onRadio(String state, String slug, String detail); }

    static volatile RadioService instance;
    static volatile Listener listener;
    static volatile float volume = 1f;

    private final Handler main = new Handler(Looper.getMainLooper());
    private ExoPlayer player;
    private MediaLibrarySession session;
    private ConnectivityManager.NetworkCallback netCb;
    private RadioCatalog catalog;

    private String title, slug, song;
    private List<String> urls = new ArrayList<>();
    private int urlIdx = 0;
    private boolean fromJs = false;       // адресът е избран от страницата (тя пробва следващия сама)
    private boolean wanted = false;       // потребителят иска да свири
    private boolean everPlayed = false;   // този адрес вече е свирил (след това грешките = прекъсната връзка)
    private boolean alarm = false;        // свири като будилник
    private boolean foreground = false;
    private boolean started = false;     // пусната с startService (а не само вързана от колата)
    private int retries = 0;
    private long bufferingSince = 0;
    private String lastState = "";
    private Ringtone ring;

    private final Runnable retry = this::reconnect;
    private final Runnable idleStop = () -> { if (!wanted) { foreground = false; stopForeground(true); stopSelf(); } };
    private final Runnable watchdog = new Runnable() {
        @Override public void run() {
            // заседнало „зареждане“ над 20 с при вече свирещ поток — свързваме наново
            if (wanted && everPlayed && player != null && player.getPlaybackState() == Player.STATE_BUFFERING
                    && bufferingSince > 0 && System.currentTimeMillis() - bufferingSince > 20000) {
                bufferingSince = 0;
                scheduleRetry("заседна");
            }
            main.postDelayed(this, 5000);
        }
    };
    private float ramp = 1f;
    private final Runnable rampUp = new Runnable() {
        @Override public void run() {
            if (!alarm || player == null) return;
            ramp = Math.min(1f, ramp + 0.05f);
            player.setVolume(ramp);
            if (ramp < 1f) main.postDelayed(this, 1500);
        }
    };

    static boolean isPlaying() { RadioService s = instance; return s != null && s.wanted; }
    static String currentSong() { RadioService s = instance; return s != null && s.wanted ? s.song : null; }
    static String currentSlug() { RadioService s = instance; return s != null && s.wanted ? s.slug : null; }

    private static AudioAttributes mediaAttrs() {
        return new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        catalog = new RadioCatalog(this);
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setUserAgent(MainActivity.defaultUa != null ? MainActivity.defaultUa : Net.CHROME_UA)
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(10000)
                .setReadTimeoutMs(15000);
        DefaultRenderersFactory rf = new DefaultRenderersFactory(this)
                .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
                .setEnableDecoderFallback(true);
        player = new ExoPlayer.Builder(this, rf)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(new DefaultDataSource.Factory(this, http)))
                // аудио фокус: при разговор спира и после продължава само
                .setAudioAttributes(mediaAttrs(), true)
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_NETWORK)
                .build();
        player.setVolume(volume);
        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_BUFFERING) { if (bufferingSince == 0) bufferingSince = System.currentTimeMillis(); emit("waiting", null); }
                else bufferingSince = 0;
                if (state == Player.STATE_ENDED && wanted) scheduleRetry("потокът спря");
                update();
            }

            @Override
            public void onIsPlayingChanged(boolean playing) {
                if (playing) {
                    everPlayed = true; retries = 0;
                    if (slug != null && urlIdx < urls.size()) catalog.rememberGood(slug, urls.get(urlIdx));
                    stopRing();
                    emit("playing", null);
                }
                update();
            }

            @Override
            public void onPlayWhenReadyChanged(boolean pwr, int reason) {
                if (pwr) {
                    // „Пусни“ от заключения екран/слушалките/колата след спиране — свързваме наново
                    if (!wanted && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST && !urls.isEmpty()) main.post(() -> restart());
                    return;
                }
                if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS) { emit("interrupted", null); update(); }
                else if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST || reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY) {
                    // пауза от заключения екран, слушалките или колата = спиране
                    wanted = false;
                    endAlarm();
                    emit("stopped", null);
                    update();
                    main.removeCallbacks(retry);
                    main.postDelayed(idleStop, 10 * 60 * 1000L);
                }
            }

            // името на песента от потока (ICY), когато радиото го дава
            @Override
            public void onMetadata(@NonNull Metadata md) {
                for (int i = 0; i < md.length(); i++) {
                    Metadata.Entry e = md.get(i);
                    if (e instanceof IcyInfo) {
                        String t = ((IcyInfo) e).title;
                        if (t != null) t = t.trim();
                        if (t != null && (t.isEmpty() || t.equals("-"))) t = null;
                        if (t == null ? song != null : !t.equals(song)) { song = t; emit("meta", t); update(); }
                    }
                }
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
                Log.w("Kinoteka", "radio error " + error.getErrorCodeName());
                if (!wanted) return;
                if (everPlayed) { scheduleRetry(error.getErrorCodeName()); return; }
                // още не е тръгнал: веднъж пак, после следващия адрес
                if (retries < 1) { scheduleRetry(error.getErrorCodeName()); return; }
                if (!fromJs && urlIdx + 1 < urls.size()) { urlIdx++; retries = 0; start(); return; }
                if (alarm) { startRing(); return; }   // няма интернет: будилникът звъни с обикновения звук
                emit("error", error.getErrorCodeName());
                if (!fromJs) emit("stopped", null);
                wanted = false; update(); main.postDelayed(idleStop, 15000);
            }
        });

        // за заключения екран, слушалките, часовника и колата: „следваща/предишна“ сменят станцията,
        // а избор на радио от колата (Android Auto) минава през play()
        Player forward = new ForwardingPlayer(player) {
            @Override public Player.Commands getAvailableCommands() {
                return super.getAvailableCommands().buildUpon()
                        .addAll(COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, COMMAND_SEEK_TO_PREVIOUS, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM).build();
            }
            @Override public boolean isCommandAvailable(int c) {
                return c == COMMAND_SEEK_TO_NEXT || c == COMMAND_SEEK_TO_NEXT_MEDIA_ITEM || c == COMMAND_SEEK_TO_PREVIOUS || c == COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM || super.isCommandAvailable(c);
            }
            @Override public void seekToNext() { step(1); }
            @Override public void seekToNextMediaItem() { step(1); }
            @Override public void seekToPrevious() { step(-1); }
            @Override public void seekToPreviousMediaItem() { step(-1); }
            @Override public void setMediaItems(@NonNull List<MediaItem> items, boolean reset) { if (!fromCar(items)) super.setMediaItems(items, reset); }
            @Override public void setMediaItems(@NonNull List<MediaItem> items, int idx, long pos) { if (!fromCar(items)) super.setMediaItems(items, idx, pos); }
            @Override public void setMediaItems(@NonNull List<MediaItem> items) { if (!fromCar(items)) super.setMediaItems(items); }
            @Override public void setMediaItem(@NonNull MediaItem item) { if (!fromCar(Collections.singletonList(item))) super.setMediaItem(item); }
            @Override public void setMediaItem(@NonNull MediaItem item, long pos) { if (!fromCar(Collections.singletonList(item))) super.setMediaItem(item, pos); }
            @Override public void setMediaItem(@NonNull MediaItem item, boolean reset) { if (!fromCar(Collections.singletonList(item))) super.setMediaItem(item, reset); }
            @Override public void prepare() { if (!wanted) super.prepare(); }
        };
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        session = new MediaLibrarySession.Builder(this, forward, new LibraryCallback())
                .setId("radio")
                .setSessionActivity(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .build();

        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm != null) {
            netCb = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(@NonNull Network n) {
                    main.post(() -> { if (wanted && player != null && (player.getPlayerError() != null || player.getPlaybackState() != Player.STATE_READY)) { main.removeCallbacks(retry); main.postDelayed(retry, 1500); } });
                }
            };
            try { cm.registerDefaultNetworkCallback(netCb); } catch (Exception ignored) { netCb = null; }
        }
        main.postDelayed(watchdog, 5000);
    }

    // ---- Android Auto: списък с радиата ----
    private class LibraryCallback implements MediaLibrarySession.Callback {
        @NonNull @Override
        public ListenableFuture<LibraryResult<MediaItem>> onGetLibraryRoot(@NonNull MediaLibrarySession s, @NonNull MediaSession.ControllerInfo c, @Nullable LibraryParams params) {
            return Futures.immediateFuture(LibraryResult.ofItem(catalog.root(), params));
        }

        @NonNull @Override
        public ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> onGetChildren(@NonNull MediaLibrarySession s, @NonNull MediaSession.ControllerInfo c, @NonNull String parentId, int page, int pageSize, @Nullable LibraryParams params) {
            List<MediaItem> all = catalog.children(parentId);
            int from = Math.min(all.size(), Math.max(0, page) * Math.max(1, pageSize));
            int to = Math.min(all.size(), from + Math.max(1, pageSize));
            return Futures.immediateFuture(LibraryResult.ofItemList(ImmutableList.copyOf(all.subList(from, to)), params));
        }

        @NonNull @Override
        public ListenableFuture<LibraryResult<MediaItem>> onGetItem(@NonNull MediaLibrarySession s, @NonNull MediaSession.ControllerInfo c, @NonNull String mediaId) {
            MediaItem it = catalog.item(mediaId);
            return Futures.immediateFuture(it != null ? LibraryResult.ofItem(it, null) : LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE));
        }

        @NonNull @Override
        public ListenableFuture<List<MediaItem>> onAddMediaItems(@NonNull MediaSession s, @NonNull MediaSession.ControllerInfo c, @NonNull List<MediaItem> items) {
            List<MediaItem> out = new ArrayList<>();
            for (MediaItem m : items) { MediaItem r = catalog.item(m.mediaId); out.add(r != null ? r : m); }
            return Futures.immediateFuture(out);
        }

        // бутонът „Пусни“ в колата/слушалките, когато приложението не свири: последното радио
        @NonNull @Override
        public ListenableFuture<MediaSession.MediaItemsWithStartPosition> onPlaybackResumption(@NonNull MediaSession s, @NonNull MediaSession.ControllerInfo c) {
            MediaItem it = catalog.item(RadioCatalog.ST + catalog.lastSlug());
            if (it == null) return Futures.immediateFailedFuture(new IllegalStateException("няма последно радио"));
            return Futures.immediateFuture(new MediaSession.MediaItemsWithStartPosition(Collections.singletonList(it), 0, C.TIME_UNSET));
        }
    }

    // радио, избрано от колата/часовника/заключения екран
    private boolean fromCar(List<MediaItem> items) {
        if (items.isEmpty() || items.get(0).mediaId == null || !items.get(0).mediaId.startsWith(RadioCatalog.ST)) return false;
        String sl = items.get(0).mediaId.substring(RadioCatalog.ST.length());
        main.post(() -> playStation(sl, false));
        return true;
    }

    @Nullable @Override
    public MediaLibrarySession onGetSession(@NonNull MediaSession.ControllerInfo controllerInfo) { return session; }

    // известието си го правим сами (с „Затвори“, „Следваща“ и състоянието на връзката)
    @Override
    public void onUpdateNotification(@NonNull MediaSession s, boolean startInForegroundRequired) { }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        started = true;
        String action = intent != null ? intent.getAction() : null;
        if (Intent.ACTION_MEDIA_BUTTON.equals(action)) { startForegroundNow(); return super.onStartCommand(intent, flags, startId); }
        startForegroundNow();
        if (ACTION_STOP.equals(action)) { stopRadio(true); return START_NOT_STICKY; }
        if (ACTION_NEXT.equals(action)) { step(1); return START_NOT_STICKY; }
        if (ACTION_TOGGLE.equals(action)) {
            if (wanted) stopRadio(false); else if (!urls.isEmpty()) restart();
            return START_NOT_STICKY;
        }
        if (ACTION_ALARM.equals(action)) { playAlarm(); return START_NOT_STICKY; }
        if (ACTION_PLAY.equals(action) && intent.getStringExtra("url") != null)
            play(intent.getStringExtra("url"), intent.getStringExtra("title"), intent.getStringExtra("slug"));
        else if (!wanted) main.postDelayed(idleStop, 15000);
        return START_NOT_STICKY;
    }

    // от страницата: един адрес (страницата сама пробва следващия при грешка)
    void play(String u, String t, String s) {
        if (alarm) endAlarm();
        begin(Collections.singletonList(u), t, s, true);
    }

    // от колата, бутоните или будилника: всички известни адреси на радиото
    void playStation(String sl, boolean asAlarm) {
        RadioCatalog.Station st = catalog.get(sl);
        if (st == null || st.urls().isEmpty()) {
            if (asAlarm) { title = "Будилник"; wanted = true; alarm = true; startRing(); update(); }
            return;
        }
        if (!asAlarm && alarm) endAlarm();
        begin(st.urls(), st.name, st.slug, false);
        emit("station", null);   // страницата обновява лентата
    }

    private void begin(List<String> list, String t, String s, boolean js) {
        main.removeCallbacks(idleStop);
        main.removeCallbacks(retry);
        boolean same = list.equals(urls) && s != null && s.equals(slug);
        urls = new ArrayList<>(list); urlIdx = 0; fromJs = js;
        title = t; slug = s;
        if (!same) { everPlayed = false; song = null; }
        wanted = true; retries = 0;
        if (s != null && !s.isEmpty()) catalog.setLast(s);
        startForegroundNow();
        start();
        update();
    }

    private void restart() { begin(urls, title, slug, fromJs); }

    private void step(int dir) {
        String next = catalog.neighbour(slug, dir);
        if (next != null) playStation(next, false);
        else emit(dir > 0 ? "next" : "prev", null);   // няма списък в паметта — страницата сменя
    }

    private void start() {
        String url = urls.get(urlIdx);
        MediaItem.Builder mb = new MediaItem.Builder().setUri(Uri.parse(url)).setMediaId(RadioCatalog.ST + (slug == null ? "" : slug))
                .setMediaMetadata(new MediaMetadata.Builder().setTitle(title).setArtist(alarm ? "Будилник" : "Радио · на живо").setStation(title).build());
        String low = url.toLowerCase();
        if (low.contains(".m3u8")) mb.setMimeType(MimeTypes.APPLICATION_M3U8);
        player.setMediaItem(mb.build());
        player.prepare();
        player.play();
        emit("waiting", null);
    }

    // ---- будилник ----
    private void playAlarm() {
        AlarmScheduler.scheduleNext(this);   // следващия път
        String sl = AlarmScheduler.slug(this);
        alarm = true;
        // звукът на будилника: силата на будилниците, без да чака аудио фокус; плавно се усилва
        player.setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_ALARM).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), false);
        ramp = 0.15f;
        player.setVolume(ramp);
        main.removeCallbacks(rampUp);
        main.postDelayed(rampUp, 1500);
        playStation(sl == null ? "" : sl, true);
        // ако до 40 с няма звук — обикновен звън
        main.postDelayed(() -> { if (alarm && wanted && player != null && !player.isPlaying()) startRing(); }, 40000);
    }

    private void endAlarm() {
        if (!alarm) return;
        alarm = false;
        main.removeCallbacks(rampUp);
        stopRing();
        if (player != null) { player.setAudioAttributes(mediaAttrs(), true); player.setVolume(volume); }
    }

    private void startRing() {
        if (ring != null && ring.isPlaying()) return;
        try {
            Uri u = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (u == null) u = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            ring = RingtoneManager.getRingtone(this, u);
            if (ring == null) return;
            ring.setAudioAttributes(new android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_ALARM).build());
            if (Build.VERSION.SDK_INT >= 28) ring.setLooping(true);
            ring.play();
        } catch (Exception e) { Log.w("Kinoteka", "ring " + e); }
    }

    private void stopRing() { if (ring != null) { try { ring.stop(); } catch (Exception ignored) { } ring = null; } }

    private void scheduleRetry(String why) {
        main.removeCallbacks(retry);
        retries++;
        long delay = Math.min(15000, 1000L << Math.min(retries - 1, 4));   // 1, 2, 4, 8, 15 с …
        emit("reconnecting", why);
        update();
        main.postDelayed(retry, delay);
    }

    private void reconnect() {
        if (!wanted || player == null || urls.isEmpty()) return;
        player.stop();
        start();
    }

    void stopRadio(boolean fromNotification) {
        wanted = false;
        endAlarm();
        main.removeCallbacks(retry);
        if (player != null) player.stop();
        if (fromNotification) emit("stopped", "notification");   // спряно от страницата — тя вече знае
        if (fromNotification) stopSelf(); else { update(); main.postDelayed(idleStop, 3000); }
    }

    void setVolume(float v) { volume = v; if (player != null && !alarm) player.setVolume(v); }

    void setCatalog(String json) { catalog.save(json); session.notifyChildrenChanged(RadioCatalog.FAVS, catalog.children(RadioCatalog.FAVS).size(), null);
        session.notifyChildrenChanged(RadioCatalog.ALL, catalog.children(RadioCatalog.ALL).size(), null); }

    private void emit(String state, String detail) {
        if (!"meta".equals(state) && !"next".equals(state) && !"prev".equals(state) && !"station".equals(state)) lastState = state;
        Listener l = listener;
        if (l != null) try { l.onRadio(state, slug, detail); } catch (Exception ignored) { }
    }

    private Notification build() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null) {
            NotificationChannel c = new NotificationChannel(CH, "Радио", NotificationManager.IMPORTANCE_LOW);
            c.setShowBadge(false);
            nm.createNotificationChannel(c);
        }
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, RadioService.class).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent next = PendingIntent.getService(this, 3, new Intent(this, RadioService.class).setAction(ACTION_NEXT), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent toggle = PendingIntent.getService(this, 2, new Intent(this, RadioService.class).setAction(ACTION_TOGGLE), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String text;
        if (!wanted) text = "Спряно";
        else if (alarm && ring != null) text = "⏰ Будилник — няма връзка с радиото";
        else if ("reconnecting".equals(lastState)) text = "Връзката прекъсна — свързвам отново…";
        else if ("interrupted".equals(lastState)) text = "На пауза (разговор) — ще продължи само";
        else if (player != null && player.isPlaying()) text = (alarm ? "⏰ " : "") + (song != null ? song : "На живо");
        else text = "Свързвам…";
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CH)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title == null || title.isEmpty() ? "Радио" : title)
                .setContentText(text)
                .setContentIntent(pi)
                .setDeleteIntent(stop)
                .setOngoing(wanted)
                .setSilent(true)
                .setCategory(alarm ? NotificationCompat.CATEGORY_ALARM : NotificationCompat.CATEGORY_TRANSPORT)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .addAction(0, wanted ? (alarm ? "Спри будилника" : "Спри") : "Пусни", alarm ? stop : toggle)
                .addAction(0, "Следваща", next)
                .addAction(0, "Затвори", stop);
        if (session != null) b.setStyle(new MediaStyleNotificationHelper.MediaStyle(session).setShowActionsInCompactView(0, 1, 2));
        return b.build();
    }

    private void startForegroundNow() {
        if (!started) {
            started = true;
            // услугата може да е само „вързана“ (колата) — първо я пускаме, после на преден план
            try { ContextCompat.startForegroundService(this, new Intent(this, RadioService.class)); } catch (Exception ignored) { }
        }
        try {
            Notification n = build();
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(NOTE_ID, n);
            foreground = true;
        } catch (Exception e) { Log.w("Kinoteka", "startForeground " + e); }
    }

    private void update() {
        if (!foreground) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        try { nm.notify(NOTE_ID, build()); } catch (Exception ignored) { }
    }

    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        // приложението е махнато от последните — радиото продължава, ако свири
        if (!wanted) stopSelf();
    }

    @Override
    public void onDestroy() {
        instance = null;
        main.removeCallbacksAndMessages(null);
        stopRing();
        if (netCb != null) {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            try { cm.unregisterNetworkCallback(netCb); } catch (Exception ignored) { }
        }
        if (wanted) emit("stopped", null);
        if (session != null) { session.release(); session = null; }
        if (player != null) { player.release(); player = null; }
        foreground = false;
        stopForeground(true);
        super.onDestroy();
    }
}
