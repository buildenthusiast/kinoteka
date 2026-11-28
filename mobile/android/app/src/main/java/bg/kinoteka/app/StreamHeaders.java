package bg.kinoteka.app;

import java.util.HashMap;
import java.util.Map;

// заглавките за текущия поток (Referer, User-Agent, …) — задават се от JS при пускане
public final class StreamHeaders {
    private static volatile Map<String, String> headers = new HashMap<>();

    public static void set(Map<String, String> h) { headers = h == null ? new HashMap<>() : new HashMap<>(h); }
    public static Map<String, String> get() { return headers; }
    public static boolean active() { return !headers.isEmpty(); }
}
