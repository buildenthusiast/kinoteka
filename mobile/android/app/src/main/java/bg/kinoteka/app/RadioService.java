package bg.kinoteka.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.Metadata;
import androidx.media3.extractor.metadata.icy.IcyInfo;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaStyleNotificationHelper;

// Радиото на телефона свири тук, а не в страницата: продължава при заключен екран,
// спира за телефонен разговор и продължава след него, а при прекъсната връзка
// само се свързва отново, докато потребителят не го спре.
@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
public class RadioService extends Service {
    static final String ACTION_PLAY = "bg.kinoteka.radio.PLAY";
    static final String ACTION_STOP = "bg.kinoteka.radio.STOP";
    static final String ACTION_TOGGLE = "bg.kinoteka.radio.TOGGLE";
    static final String ACTION_NEXT = "bg.kinoteka.radio.NEXT";
    private static final String CH = "radio";
    private static final int NOTE_ID = 2;

    interface Listener { void onRadio(String state, String slug, String detail); }

    static volatile RadioService instance;
    static volatile Listener listener;
    static volatile float volume = 1f;

    private final Handler main = new Handler(Looper.getMainLooper());
    private ExoPlayer player;
    private MediaSession session;
    private ConnectivityManager.NetworkCallback netCb;

    private String url, title, slug, song;
    private boolean wanted = false;       // потребителят иска да свири
    private boolean everPlayed = false;   // този адрес вече е свирил (след това грешките = прекъсната връзка)
    private int retries = 0;
    private long bufferingSince = 0;
    private String lastState = "";

    private final Runnable retry = this::reconnect;
    private final Runnable idleStop = () -> { if (!wanted) stopSelf(); };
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

    static boolean isPlaying() { RadioService s = instance; return s != null && s.wanted; }
    static String currentSong() { RadioService s = instance; return s != null && s.wanted ? s.song : null; }
    static String currentSlug() { RadioService s = instance; return s != null && s.wanted ? s.slug : null; }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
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
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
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
                if (playing) { everPlayed = true; retries = 0; emit("playing", null); }
                update();
            }

            @Override
            public void onPlayWhenReadyChanged(boolean pwr, int reason) {
                if (pwr) {
                    // „Пусни“ от заключения екран/слушалките след спиране — свързваме наново
                    if (!wanted && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST && url != null) main.post(() -> play(url, title, slug));
                    return;
                }
                if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS) emit("interrupted", null);
                else if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST || reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY) {
                    // пауза от заключения екран, слушалките или часовника = спиране
                    wanted = false;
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
                if (!everPlayed && retries >= 1) { emit("error", error.getErrorCodeName()); wanted = false; update(); main.postDelayed(idleStop, 15000); return; }
                scheduleRetry(error.getErrorCodeName());
            }
        });
        // за заключения екран, слушалките, часовника и колата: „следваща/предишна“ сменят станцията
        Player forward = new ForwardingPlayer(player) {
            @Override public Player.Commands getAvailableCommands() {
                return super.getAvailableCommands().buildUpon()
                        .addAll(COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, COMMAND_SEEK_TO_PREVIOUS, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM).build();
            }
            @Override public boolean isCommandAvailable(int c) {
                return c == COMMAND_SEEK_TO_NEXT || c == COMMAND_SEEK_TO_NEXT_MEDIA_ITEM || c == COMMAND_SEEK_TO_PREVIOUS || c == COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM || super.isCommandAvailable(c);
            }
            @Override public void seekToNext() { emit("next", null); }
            @Override public void seekToNextMediaItem() { emit("next", null); }
            @Override public void seekToPrevious() { emit("prev", null); }
            @Override public void seekToPreviousMediaItem() { emit("prev", null); }
        };
        session = new MediaSession.Builder(this, forward).setId("radio").build();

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

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForegroundNow();
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) { stopRadio(true); return START_NOT_STICKY; }
        if (ACTION_NEXT.equals(action)) { emit("next", null); return START_NOT_STICKY; }
        if (ACTION_TOGGLE.equals(action)) {
            if (wanted) stopRadio(false); else if (url != null) play(url, title, slug);
            return START_NOT_STICKY;
        }
        if (ACTION_PLAY.equals(action) && intent.getStringExtra("url") != null)
            play(intent.getStringExtra("url"), intent.getStringExtra("title"), intent.getStringExtra("slug"));
        else if (!wanted) main.postDelayed(idleStop, 15000);
        return START_NOT_STICKY;
    }

    void play(String u, String t, String s) {
        main.removeCallbacks(idleStop);
        main.removeCallbacks(retry);
        boolean same = u.equals(url);
        url = u; title = t; slug = s;
        if (!same) { everPlayed = false; song = null; }
        wanted = true; retries = 0;
        start();
        update();
    }

    private void start() {
        MediaItem.Builder mb = new MediaItem.Builder().setUri(Uri.parse(url))
                .setMediaMetadata(new MediaMetadata.Builder().setTitle(title).setArtist("Радио · на живо").setStation(title).build());
        String low = url.toLowerCase();
        if (low.contains(".m3u8")) mb.setMimeType(MimeTypes.APPLICATION_M3U8);
        player.setMediaItem(mb.build());
        player.prepare();
        player.play();
        emit("waiting", null);
    }

    private void scheduleRetry(String why) {
        main.removeCallbacks(retry);
        retries++;
        long delay = Math.min(15000, 1000L << Math.min(retries - 1, 4));   // 1, 2, 4, 8, 15 с …
        emit("reconnecting", why);
        update();
        main.postDelayed(retry, delay);
    }

    private void reconnect() {
        if (!wanted || player == null || url == null) return;
        player.stop();
        start();
    }

    void stopRadio(boolean fromNotification) {
        wanted = false;
        main.removeCallbacks(retry);
        if (player != null) player.stop();
        if (fromNotification) emit("stopped", "notification");   // спряно от страницата — тя вече знае
        if (fromNotification) stopSelf(); else { update(); main.postDelayed(idleStop, 3000); }
    }

    void setVolume(float v) { volume = v; if (player != null) player.setVolume(v); }

    private void emit(String state, String detail) {
        if (!"meta".equals(state) && !"next".equals(state) && !"prev".equals(state)) lastState = state;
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
        else if ("reconnecting".equals(lastState)) text = "Връзката прекъсна — свързвам отново…";
        else if ("interrupted".equals(lastState)) text = "На пауза (разговор) — ще продължи само";
        else if (player != null && player.isPlaying()) text = song != null ? song : "На живо";
        else text = "Свързвам…";
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CH)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title == null || title.isEmpty() ? "Радио" : title)
                .setContentText(text)
                .setContentIntent(pi)
                .setDeleteIntent(stop)
                .setOngoing(wanted)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .addAction(0, wanted ? "Спри" : "Пусни", toggle)
                .addAction(0, "Следваща", next)
                .addAction(0, "Затвори", stop);
        if (session != null) b.setStyle(new MediaStyleNotificationHelper.MediaStyle(session).setShowActionsInCompactView(0, 1, 2));
        return b.build();
    }

    private void startForegroundNow() {
        Notification n = build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(NOTE_ID, n);
    }

    private void update() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        try { nm.notify(NOTE_ID, build()); } catch (Exception ignored) { }
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // приложението е махнато от последните — радиото продължава, ако свири
        if (!wanted) stopSelf();
    }

    @Override
    public void onDestroy() {
        instance = null;
        main.removeCallbacksAndMessages(null);
        if (netCb != null) {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            try { cm.unregisterNetworkCallback(netCb); } catch (Exception ignored) { }
        }
        if (wanted) emit("stopped", null);
        if (session != null) { session.release(); session = null; }
        if (player != null) { player.release(); player = null; }
        stopForeground(true);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
