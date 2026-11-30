package bg.kinoteka.app;

import android.app.Activity;
import android.net.Uri;
import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

import java.util.Map;

// Заявките на страницата към други сървъри (плейлисти и сегменти на hls.js, потоци с нужни заглавки)
// се правят от приложението, както Electron го прави на компютъра: добавят се Referer/User-Agent
// и CORS заглавки. Картинките и обикновеното видео/аудио (с Range) си вървят директно.
public class KinoWebViewClient extends BridgeWebViewClient {
    private final Bridge bridge;

    public KinoWebViewClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        try {
            Uri u = request.getUrl();
            String scheme = u.getScheme(), host = u.getHost();
            if (("http".equals(scheme) || "https".equals(scheme)) && host != null && !request.isForMainFrame()
                    && "GET".equalsIgnoreCase(request.getMethod()) && !isLocal(host)) {
                Map<String, String> h = request.getRequestHeaders();
                String accept = Net.header(h, "Accept");
                boolean image = accept != null && accept.startsWith("image/");
                boolean range = Net.header(h, "Range") != null;
                if (!image && (!range || StreamHeaders.active())) return Net.proxy(u.toString(), h);
            }
        } catch (Exception ignored) { }
        return super.shouldInterceptRequest(view, request);
    }

    // ако страницата изчерпа паметта и системата я спре, приложението не се затваря, а я зарежда наново
    @Override
    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        Log.w("Kinoteka", "WebView renderer gone, crashed=" + (detail != null && detail.didCrash()));
        Activity a = bridge.getActivity();
        if (a != null) a.runOnUiThread(a::recreate);
        return true;
    }

    private boolean isLocal(String host) {
        String own = bridge.getHost();
        return host.equals("localhost") || host.equals("127.0.0.1") || (own != null && host.equals(own));
    }
}
