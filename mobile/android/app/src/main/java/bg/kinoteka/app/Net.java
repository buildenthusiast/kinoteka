package bg.kinoteka.app;

import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class Net {
    static final String CHROME_UA = "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";

    static String header(Map<String, String> h, String name) {
        if (h == null) return null;
        for (Map.Entry<String, String> e : h.entrySet()) if (e.getKey() != null && e.getKey().equalsIgnoreCase(name)) return e.getValue();
        return null;
    }

    static final class Result {
        int status;
        String url;
        Map<String, String> headers = new HashMap<>();
        byte[] body;
        boolean truncated;
    }

    // отваря връзка и следва пренасочванията (вкл. https -> http, което HttpURLConnection не прави сам)
    static HttpURLConnection open(String url, String method, Map<String, String> headers, byte[] body, int timeout, boolean follow) throws IOException {
        String cur = url;
        for (int i = 0; i < 8; i++) {
            HttpURLConnection c = (HttpURLConnection) new URL(cur).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(Math.min(timeout, 15000));
            c.setReadTimeout(timeout);
            c.setRequestMethod(method);
            boolean ua = false;
            if (headers != null) for (Map.Entry<String, String> e : headers.entrySet()) {
                if (e.getKey() == null || e.getValue() == null) continue;
                c.setRequestProperty(e.getKey(), e.getValue());
                if (e.getKey().equalsIgnoreCase("User-Agent")) ua = true;
            }
            if (!ua) c.setRequestProperty("User-Agent", MainActivity.defaultUa != null ? MainActivity.defaultUa : CHROME_UA);
            if (body != null && body.length > 0) {
                c.setDoOutput(true);
                try (OutputStream os = c.getOutputStream()) { os.write(body); }
            } else if ("POST".equals(method) || "PUT".equals(method)) {
                c.setFixedLengthStreamingMode(0);
                c.setDoOutput(true);
                c.getOutputStream().close();
            }
            int code = c.getResponseCode();
            String loc = c.getHeaderField("Location");
            if (follow && code >= 300 && code < 400 && loc != null) {
                cur = new URL(new URL(cur), loc).toString();
                c.disconnect();
                if (code == 303) { method = "GET"; body = null; }
                continue;
            }
            return c;
        }
        throw new IOException("твърде много пренасочвания");
    }

    static Map<String, String> flatHeaders(HttpURLConnection c) {
        Map<String, String> out = new HashMap<>();
        for (Map.Entry<String, List<String>> e : c.getHeaderFields().entrySet()) {
            if (e.getKey() == null || e.getValue() == null) continue;
            out.put(e.getKey().toLowerCase(Locale.ROOT), String.join(", ", e.getValue()));
        }
        return out;
    }

    static InputStream stream(HttpURLConnection c) throws IOException {
        try { return c.getInputStream(); } catch (IOException e) {
            InputStream es = c.getErrorStream();
            return es != null ? es : new ByteArrayInputStream(new byte[0]);
        }
    }

    // за JS (lib/*.js): цял отговор в паметта, най-много maxBytes. Безкрайни аудио/видео потоци се режат на 64 KB.
    static Result request(String url, String method, Map<String, String> headers, byte[] body, int timeout, int maxBytes, boolean follow) throws IOException {
        HttpURLConnection c = open(url, method, headers, body, timeout, follow);
        Result r = new Result();
        try {
            r.status = c.getResponseCode();
            r.url = c.getURL().toString();
            r.headers = flatHeaders(c);
            String type = r.headers.containsKey("content-type") ? r.headers.get("content-type").toLowerCase(Locale.ROOT) : "";
            int cap = maxBytes;
            if ((type.startsWith("audio/") || type.startsWith("video/")) && !type.contains("mpegurl")) cap = Math.min(cap, 64 * 1024);
            long deadline = System.currentTimeMillis() + Math.max(timeout, 30000) * 3L;
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            try (InputStream in = stream(c)) {
                byte[] buf = new byte[32768];
                int n;
                while ((n = in.read(buf)) > 0) {
                    int take = Math.min(n, cap - bo.size());
                    bo.write(buf, 0, take);
                    if (bo.size() >= cap || System.currentTimeMillis() > deadline) { r.truncated = true; break; }
                }
            }
            r.body = bo.toByteArray();
        } finally { c.disconnect(); }
        return r;
    }

    private static final Pattern URI_ATTR = Pattern.compile("URI=\"([^\"]+)\"");

    // относителните адреси в плейлиста стават абсолютни спрямо истинския адрес след пренасочване
    static String absolutize(String text, String base) {
        URI b = URI.create(base);
        StringBuilder sb = new StringBuilder();
        for (String line : text.split("\n", -1)) {
            String t = line.trim();
            if (t.isEmpty()) { sb.append(line).append('\n'); continue; }
            if (t.startsWith("#")) {
                Matcher m = URI_ATTR.matcher(line);
                StringBuffer out = new StringBuffer();
                while (m.find()) m.appendReplacement(out, Matcher.quoteReplacement("URI=\"" + resolve(b, m.group(1)) + "\""));
                m.appendTail(out);
                sb.append(out).append('\n');
            } else sb.append(resolve(b, t)).append('\n');
        }
        if (sb.length() > 0) sb.setLength(sb.length() - 1);
        return sb.toString();
    }

    private static String resolve(URI base, String rel) {
        try { return base.resolve(rel.replace(" ", "%20")).toString(); } catch (Exception e) { return rel; }
    }

    private static WebResourceResponse error(int code, String msg) {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        return new WebResourceResponse("text/plain", "utf-8", code, msg, h, new ByteArrayInputStream(msg.getBytes(StandardCharsets.UTF_8)));
    }

    static WebResourceResponse proxy(String url, Map<String, String> reqHeaders) {
        Map<String, String> h = new HashMap<>();
        if (reqHeaders != null) for (Map.Entry<String, String> e : reqHeaders.entrySet()) {
            String k = e.getKey();
            if (k == null) continue;
            String lk = k.toLowerCase(Locale.ROOT);
            if (lk.equals("origin") || lk.equals("referer") || lk.equals("accept-encoding") || lk.equals("host") || lk.startsWith("sec-") || lk.equals("x-requested-with")) continue;
            h.put(k, e.getValue());
        }
        for (Map.Entry<String, String> e : StreamHeaders.get().entrySet()) h.put(e.getKey(), e.getValue());
        HttpURLConnection c;
        try {
            c = open(url, "GET", h, null, 20000, true);
        } catch (Exception e) {
            return error(504, "Gateway Timeout");
        }
        try {
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) code = 502;
            String finalUrl = c.getURL().toString();
            Map<String, String> out = new HashMap<>();
            String type = null;
            for (Map.Entry<String, List<String>> e : c.getHeaderFields().entrySet()) {
                String k = e.getKey();
                if (k == null || e.getValue() == null) continue;
                String lk = k.toLowerCase(Locale.ROOT);
                if (lk.startsWith("access-control-") || lk.equals("content-encoding") || lk.equals("transfer-encoding") || lk.equals("set-cookie")
                        || lk.equals("connection") || lk.equals("content-security-policy")) continue;
                if (lk.equals("content-type")) type = String.join(", ", e.getValue());
                out.put(k, String.join(", ", e.getValue()));
            }
            out.put("Access-Control-Allow-Origin", "*");
            out.put("Access-Control-Expose-Headers", "*");
            String mime = "application/octet-stream", enc = null;
            if (type != null) {
                String[] p = type.split(";");
                mime = p[0].trim();
                for (int i = 1; i < p.length; i++) { String s = p[i].trim(); if (s.toLowerCase(Locale.ROOT).startsWith("charset=")) enc = s.substring(8); }
            }
            InputStream in = stream(c);
            boolean redirected = !finalUrl.equals(url);
            boolean playlist = mime.toLowerCase(Locale.ROOT).contains("mpegurl") || finalUrl.toLowerCase(Locale.ROOT).matches(".*\\.m3u8?(\\?.*)?$");
            if (redirected && playlist && code < 300) {
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0 && bo.size() < 8 * 1024 * 1024) bo.write(buf, 0, n);
                in.close();
                c.disconnect();
                byte[] b = absolutize(bo.toString("UTF-8"), finalUrl).getBytes(StandardCharsets.UTF_8);
                out.remove("Content-Length"); out.remove("content-length");
                out.put("Content-Length", String.valueOf(b.length));
                in = new ByteArrayInputStream(b);
                enc = "utf-8";
            }
            String reason = c.getResponseMessage();
            if (reason == null || reason.trim().isEmpty()) reason = code < 400 ? "OK" : "Error";
            return new WebResourceResponse(mime, enc, code, reason, out, in);
        } catch (Exception e) {
            c.disconnect();
            return error(502, "Bad Gateway");
        }
    }
}
