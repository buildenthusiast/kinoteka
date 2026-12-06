package bg.kinoteka.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

// Списъкът с радиата за родната част (колата, будилника, „следваща станция“ от заключения екран).
// Страницата го изпраща при всяко пускане на приложението (radioCatalog), а работещите адреси се помнят.
final class RadioCatalog {
    static final String ROOT = "root", FAVS = "favs", ALL = "all", ST = "st:";

    static final class Station {
        String slug, name, logo;
        List<String> streams = new ArrayList<>();
        String good;
        List<String> urls() {
            Set<String> out = new LinkedHashSet<>();
            if (good != null) out.add(good);
            for (String u : streams) if (u.startsWith("http")) out.add(u);
            return new ArrayList<>(out);
        }
    }

    private final Context ctx;
    private final SharedPreferences prefs;
    private final Map<String, Station> stations = new LinkedHashMap<>();
    private final List<String> favs = new ArrayList<>();

    RadioCatalog(Context c) {
        ctx = c.getApplicationContext();
        prefs = ctx.getSharedPreferences("radio", Context.MODE_PRIVATE);
        load();
    }

    private File file() { return new File(ctx.getFilesDir(), "radio-catalog.json"); }

    private void load() {
        try (FileInputStream in = new FileInputStream(file())) {
            byte[] b = new byte[(int) file().length()];
            int n = 0, r;
            while (n < b.length && (r = in.read(b, n, b.length - n)) > 0) n += r;
            parse(new String(b, 0, n, StandardCharsets.UTF_8));
        } catch (Exception ignored) { }
    }

    synchronized void save(String json) {
        try (FileOutputStream out = new FileOutputStream(file())) { out.write(json.getBytes(StandardCharsets.UTF_8)); } catch (Exception ignored) { }
        parse(json);
    }

    private synchronized void parse(String json) {
        try {
            JSONObject o = new JSONObject(json);
            stations.clear(); favs.clear();
            JSONArray a = o.optJSONArray("stations");
            if (a != null) for (int i = 0; i < a.length(); i++) {
                JSONObject j = a.getJSONObject(i);
                Station s = new Station();
                s.slug = j.optString("slug"); s.name = j.optString("name"); s.logo = j.optString("logo", null);
                JSONArray st = j.optJSONArray("streams");
                if (st != null) for (int k = 0; k < st.length(); k++) s.streams.add(st.getString(k));
                s.good = prefs.getString("good:" + s.slug, null);
                if (!s.slug.isEmpty()) stations.put(s.slug, s);
            }
            JSONArray f = o.optJSONArray("favs");
            if (f != null) for (int i = 0; i < f.length(); i++) if (stations.containsKey(f.getString(i))) favs.add(f.getString(i));
        } catch (Exception ignored) { }
    }

    synchronized Station get(String slug) { return slug == null ? null : stations.get(slug); }

    synchronized void rememberGood(String slug, String url) {
        Station s = stations.get(slug);
        if (s != null) s.good = url;
        prefs.edit().putString("good:" + slug, url).apply();
    }

    void setLast(String slug) { prefs.edit().putString("last", slug).apply(); }
    String lastSlug() { return prefs.getString("last", ""); }

    // ред: любимите, после останалите
    private synchronized List<String> order() {
        List<String> out = new ArrayList<>(favs);
        for (String k : stations.keySet()) if (!favs.contains(k)) out.add(k);
        return out;
    }

    synchronized String neighbour(String slug, int dir) {
        // „следваща“ върви в любимите, ако текущото е любимо и има поне две
        List<String> list = favs.contains(slug) && favs.size() > 1 ? favs : order();
        if (list.isEmpty()) return null;
        int i = list.indexOf(slug);
        if (i < 0) return list.get(0);
        return list.get(((i + dir) % list.size() + list.size()) % list.size());
    }

    MediaItem root() { return folder(ROOT, ctx.getString(R.string.app_name) + " — радио"); }

    private static MediaItem folder(String id, String title) {
        return new MediaItem.Builder().setMediaId(id).setMediaMetadata(new MediaMetadata.Builder()
                .setTitle(title).setIsBrowsable(true).setIsPlayable(false)
                .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_RADIO_STATIONS).build()).build();
    }

    synchronized MediaItem item(String id) {
        if (id == null) return null;
        if (ROOT.equals(id)) return root();
        if (FAVS.equals(id)) return folder(FAVS, "★ Любими");
        if (ALL.equals(id)) return folder(ALL, "Всички радиа");
        if (!id.startsWith(ST)) return null;
        Station s = stations.get(id.substring(ST.length()));
        if (s == null) return null;
        MediaMetadata.Builder m = new MediaMetadata.Builder().setTitle(s.name).setStation(s.name).setArtist("Радио")
                .setIsBrowsable(false).setIsPlayable(true).setMediaType(MediaMetadata.MEDIA_TYPE_RADIO_STATION);
        if (s.logo != null && s.logo.startsWith("http")) m.setArtworkUri(Uri.parse(s.logo));
        List<String> u = s.urls();
        MediaItem.Builder b = new MediaItem.Builder().setMediaId(id).setMediaMetadata(m.build());
        if (!u.isEmpty()) b.setUri(u.get(0));
        return b.build();
    }

    synchronized List<MediaItem> children(String parent) {
        List<MediaItem> out = new ArrayList<>();
        if (ROOT.equals(parent)) {
            if (!favs.isEmpty()) out.add(item(FAVS));
            out.add(item(ALL));
        } else if (FAVS.equals(parent)) {
            for (String k : favs) out.add(item(ST + k));
        } else if (ALL.equals(parent)) {
            for (String k : order()) out.add(item(ST + k));
        }
        return out;
    }
}
