package bg.kinoteka.app;

import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    static volatile String defaultUa = null;
    static volatile int insetTop = 0, insetBottom = 0, insetLeft = 0, insetRight = 0;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(KinoPlugin.class);
        super.onCreate(savedInstanceState);
        WebView wv = getBridge().getWebView();
        WebSettings ws = wv.getSettings();
        ws.setMediaPlaybackRequiresUserGesture(false);
        defaultUa = ws.getUserAgentString();
        // мрежови заявки на hls.js/плейъра минават през приложението: CORS, Referer, User-Agent
        getBridge().setWebViewClient(new KinoWebViewClient(getBridge()));
        // отстъпи за лентите на системата (edge-to-edge) -> CSS променливи --sat/--sab/--sal/--sar
        ViewCompat.setOnApplyWindowInsetsListener(getWindow().getDecorView(), (v, insets) -> {
            Insets b = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            float d = getResources().getDisplayMetrics().density;
            insetTop = Math.round(b.top / d); insetBottom = Math.round(b.bottom / d);
            insetLeft = Math.round(b.left / d); insetRight = Math.round(b.right / d);
            pushInsets();
            return ViewCompat.onApplyWindowInsets(v, insets);
        });
    }

    void pushInsets() {
        WebView wv = getBridge() == null ? null : getBridge().getWebView();
        if (wv == null) return;
        String js = "(function(s){s.setProperty('--sat','" + insetTop + "px');s.setProperty('--sab','" + insetBottom + "px');s.setProperty('--sal','" + insetLeft + "px');s.setProperty('--sar','" + insetRight + "px');})(document.documentElement.style)";
        wv.post(() -> wv.evaluateJavascript(js, null));
    }
}
