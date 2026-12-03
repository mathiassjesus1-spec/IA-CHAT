package com.mathias.iachat;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.webkit.JavascriptInterface;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.List;

/**
 * The owner's MausBot server in a full-screen window. The server's address is asked once and kept on the phone;
 * holding Back opens that screen again. Nothing leaves the phone but requests to that one address.
 */
public class MainActivity extends Activity {
    private static final String PREFS = "iachat";
    private static final String KEY_SERVER = "servidor";
    private static final int ASK_MEDIA = 1;
    private static final int PICK_FILE = 2;
    private static final int ASK_NOTIFY = 3;
    private static WeakReference<MainActivity> atual = new WeakReference<>(null);

    private FrameLayout root;
    private WebView web;
    private String server;
    private PermissionRequest waitingMedia;
    private ValueCallback<Uri[]> waitingFiles;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        atual = new WeakReference<>(this);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.fundo));
        root.setFitsSystemWindows(true);
        setContentView(root);
        server = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_SERVER, "");
        // The owner's own server comes built in, so the app opens straight to it. The first address (the bare
        // Tailscale IP over http) can't use the microphone, so it moves to the https name on its own.
        if (server.isEmpty() || server.startsWith("http://100.108.255.89")) {
            server = getString(R.string.servidor_padrao);
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_SERVER, server).apply();
        }
        openServer();
    }

    /** A full address with a scheme and a host, without a trailing slash; null when it is not one. */
    static String cleanAddress(String typed) {
        String text = typed == null ? "" : typed.trim();
        if (text.isEmpty()) return null;
        if (!text.contains("://")) text = "https://" + text;
        Uri uri = Uri.parse(text);
        String scheme = uri.getScheme();
        if (uri.getHost() == null || uri.getHost().isEmpty()) return null;
        if (!"https".equals(scheme) && !"http".equals(scheme)) return null;
        while (text.endsWith("/")) text = text.substring(0, text.length() - 1);
        return text;
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private TextView text(int resource, int sizeSp, int color) {
        TextView view = new TextView(this);
        view.setText(resource);
        view.setTextSize(sizeSp);
        view.setTextColor(color);
        return view;
    }

    private LinearLayout column() {
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER_VERTICAL);
        column.setPadding(dp(28), dp(28), dp(28), dp(28));
        return column;
    }

    private void show(View view) {
        root.removeAllViews();
        root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void showAddress(String problem) {
        LinearLayout column = column();
        column.addView(text(R.string.titulo, 22, Color.WHITE));
        TextView help = text(R.string.ajuda, 14, 0xFFA1A6B0);
        help.setPadding(0, dp(8), 0, dp(20));
        column.addView(help);

        final EditText field = new EditText(this);
        field.setHint(R.string.exemplo);
        field.setText(server);
        field.setSingleLine(true);
        field.setTextColor(Color.WHITE);
        field.setHintTextColor(0xFF6B7280);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        field.setImeOptions(EditorInfo.IME_ACTION_GO);
        column.addView(field);

        final TextView warning = text(R.string.endereco_ruim, 13, 0xFFF87171);
        warning.setPadding(0, dp(8), 0, 0);
        warning.setVisibility(problem == null ? View.GONE : View.VISIBLE);
        if (problem != null) warning.setText(problem);
        column.addView(warning);

        Button enter = new Button(this);
        enter.setText(R.string.entrar);
        LinearLayout.LayoutParams gap = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        gap.topMargin = dp(20);
        column.addView(enter, gap);

        final Runnable save = () -> {
            String address = cleanAddress(field.getText().toString());
            if (address == null) {
                warning.setText(R.string.endereco_ruim);
                warning.setVisibility(View.VISIBLE);
                return;
            }
            server = address;
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_SERVER, address).apply();
            openServer();
        };
        enter.setOnClickListener((view) -> save.run());
        field.setOnEditorActionListener((view, action, event) -> {
            save.run();
            return true;
        });
        closeWeb();
        show(column);
    }

    private void showOffline() {
        LinearLayout column = column();
        column.addView(text(R.string.sem_conexao, 16, Color.WHITE));
        Button retry = new Button(this);
        retry.setText(R.string.tentar);
        LinearLayout.LayoutParams gap = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        gap.topMargin = dp(20);
        column.addView(retry, gap);
        Button change = new Button(this);
        change.setText(R.string.trocar);
        column.addView(change);
        retry.setOnClickListener((view) -> openServer());
        change.setOnClickListener((view) -> showAddress(null));
        closeWeb();
        show(column);
    }

    private void closeWeb() {
        // The page holds the call: without it nothing may stay on.
        Ligacao.parar(this);
        if (web == null) return;
        web.stopLoading();
        web.destroy();
        web = null;
    }

    private boolean sameServer(Uri uri) {
        Uri home = Uri.parse(server);
        return home.getHost() != null && home.getHost().equalsIgnoreCase(uri.getHost());
    }

    private void openServer() {
        closeWeb();
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.fundo));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUserAgentString(settings.getUserAgentString() + " IACHAT-Android");
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (sameServer(request.getUrl())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                } catch (RuntimeException ignored) {
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline();
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                // Only the owner's own server may use the microphone or the camera.
                if (!sameServer(request.getOrigin())) {
                    request.deny();
                    return;
                }
                List<String> needed = new ArrayList<>();
                for (String resource : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) needed.add(Manifest.permission.RECORD_AUDIO);
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) needed.add(Manifest.permission.CAMERA);
                }
                List<String> missing = new ArrayList<>();
                for (String permission : needed) {
                    if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) missing.add(permission);
                }
                if (missing.isEmpty()) {
                    request.grant(request.getResources());
                    return;
                }
                if (waitingMedia != null) waitingMedia.deny();
                waitingMedia = request;
                requestPermissions(missing.toArray(new String[0]), ASK_MEDIA);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (waitingFiles != null) waitingFiles.onReceiveValue(null);
                waitingFiles = callback;
                try {
                    startActivityForResult(params.createIntent(), PICK_FILE);
                } catch (RuntimeException error) {
                    waitingFiles = null;
                    return false;
                }
                return true;
            }
        });
        web.addJavascriptInterface(new Ponte(), "IaChatNativo");
        show(web);
        web.loadUrl(server);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == ASK_NOTIFY) {
            Ligacao.renovar();
            return;
        }
        if (code != ASK_MEDIA || waitingMedia == null) return;
        boolean all = results.length > 0;
        for (int result : results) all = all && result == PackageManager.PERMISSION_GRANTED;
        if (all) waitingMedia.grant(waitingMedia.getResources());
        else waitingMedia.deny();
        waitingMedia = null;
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != PICK_FILE || waitingFiles == null) return;
        waitingFiles.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        waitingFiles = null;
    }

    @Override
    public boolean onKeyDown(int key, KeyEvent event) {
        if (key == KeyEvent.KEYCODE_BACK) {
            event.startTracking();
            return true;
        }
        return super.onKeyDown(key, event);
    }

    @Override
    public boolean onKeyLongPress(int key, KeyEvent event) {
        if (key == KeyEvent.KEYCODE_BACK) {
            showAddress(null);
            return true;
        }
        return super.onKeyLongPress(key, event);
    }

    @Override
    public boolean onKeyUp(int key, KeyEvent event) {
        if (key == KeyEvent.KEYCODE_BACK && event.isTracking() && !event.isCanceled()) {
            if (web != null && web.canGoBack()) web.goBack();
            else moveTaskToBack(true);
            return true;
        }
        return super.onKeyUp(key, event);
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    /** Mute or Hang up from the island, handed to the page, which owns the microphone and the connection. */
    static void mandarParaPagina(String acao) {
        MainActivity tela = atual.get();
        if (tela == null) return;
        tela.runOnUiThread(() -> {
            if (tela.web == null) return;
            tela.web.evaluateJavascript("window.dispatchEvent(new CustomEvent('iachat-nativo',{detail:" + JSONObject.quote(acao) + "}))", null);
        });
    }

    /** The strips by the clock and under the page show the window behind the page: same color as the page. */
    @SuppressWarnings("deprecation")
    private void pintarFaixas(int cor) {
        root.setBackgroundColor(cor);
        getWindow().getDecorView().setBackgroundColor(cor);
        getWindow().setStatusBarColor(cor);
        getWindow().setNavigationBarColor(cor);
        // A light ground needs dark clock and icons, a dark one light ones.
        double luz = (0.299 * Color.red(cor) + 0.587 * Color.green(cor) + 0.114 * Color.blue(cor)) / 255;
        int claros = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        if (android.os.Build.VERSION.SDK_INT >= 30 && getWindow().getInsetsController() != null) {
            getWindow().getInsetsController().setSystemBarsAppearance(luz > 0.6 ? claros : 0, claros);
        }
        if (web != null) web.setBackgroundColor(cor);
    }

    private boolean pedidoAviso = false;

    /** Without this permission (Android 13+) the call still works with the screen off, but the island can't show. */
    private void pedirAvisos() {
        if (pedidoAviso || android.os.Build.VERSION.SDK_INT < 33) return;
        pedidoAviso = true;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, ASK_NOTIFY);
        }
    }

    /**
     * The page tells the phone when a call opens, changes or ends (src/lib/native-call.ts). Only the owner's server may:
     * every call checks the address the window shows now.
     */
    private final class Ponte {
        @JavascriptInterface
        public void ligacao(String json) {
            runOnUiThread(() -> {
                if (!daPagina()) return;
                try {
                    JSONObject j = new JSONObject(json);
                    String titulo = j.optString("titulo", "IA-CHAT");
                    if (titulo.length() > 60) titulo = titulo.substring(0, 60);
                    String texto = j.optString("texto", "");
                    if (texto.length() > 140) texto = texto.substring(0, 140);
                    pedirAvisos();
                    Ligacao.mostrar(MainActivity.this, titulo, texto, j.optBoolean("falando"), j.optBoolean("mudo"), j.optBoolean("chatOn"));
                } catch (Exception ignorado) {
                }
            });
        }

        /** The page's ground (its theme): the strips by the clock and under the page take the same color. */
        @JavascriptInterface
        public void cor(String hex) {
            runOnUiThread(() -> {
                if (!daPagina() || hex == null || !hex.matches("#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3}")) return;
                try {
                    pintarFaixas(Color.parseColor(hex.length() == 4
                        ? "#" + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2) + hex.charAt(3) + hex.charAt(3)
                        : hex));
                } catch (RuntimeException ignorado) {
                }
            });
        }

        @JavascriptInterface
        public void fim() {
            runOnUiThread(() -> {
                if (daPagina()) Ligacao.parar(MainActivity.this);
            });
        }

        private boolean daPagina() {
            String url = web == null ? null : web.getUrl();
            return url != null && sameServer(Uri.parse(url));
        }
    }

    @Override
    protected void onDestroy() {
        closeWeb();
        super.onDestroy();
    }
}
