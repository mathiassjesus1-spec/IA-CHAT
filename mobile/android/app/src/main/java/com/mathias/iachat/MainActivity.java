package com.mathias.iachat;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.content.MutableContextWrapper;
import android.text.InputType;
import android.util.Base64;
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
    // The page outlives a closed window while a call is on: Android keeps the call's service, and the page with it.
    private static WebView pagina;
    private static MutableContextWrapper paginaContexto;
    private static String paginaServidor;
    private static final Handler principal = new Handler(Looper.getMainLooper());

    private FrameLayout root;
    private WebView web;
    private String server;
    private PermissionRequest waitingMedia;
    private ValueCallback<Uri[]> waitingFiles;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        atual = new WeakReference<>(this);
        app = getApplicationContext();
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
        web = null;
        soltarPagina();
    }

    /** The page holds the call: without it nothing may stay on. */
    private static void soltarPagina() {
        principal.removeCallbacks(soltarSeSemJanela);
        if (app != null) {
            Ligacao.escutar(app, false);
            Ligacao.trabalho(app, "", "", "");
            Ligacao.parar(app);
        }
        if (pagina == null) return;
        WebView velha = pagina;
        pagina = null;
        paginaContexto = null;
        paginaServidor = null;
        if (velha.getParent() instanceof ViewGroup) ((ViewGroup) velha.getParent()).removeView(velha);
        velha.stopLoading();
        velha.destroy();
    }

    private static Context app;

    /** After a Hang up from the island with the window closed: the page goes too, so the microphone can't stay on. */
    private static final Runnable soltarSeSemJanela = () -> {
        if (atual.get() == null && !Ligacao.mantem()) soltarPagina();
    };

    static void soltarDepoisSeSemJanela() {
        principal.removeCallbacks(soltarSeSemJanela);
        principal.postDelayed(soltarSeSemJanela, 3_000);
    }

    private static boolean doServidor(Uri uri) {
        if (paginaServidor == null || uri == null) return false;
        Uri home = Uri.parse(paginaServidor);
        return home.getHost() != null && home.getHost().equalsIgnoreCase(uri.getHost());
    }

    private void openServer() {
        // A call kept the page alive while the window was closed: the same page, the same call.
        if (pagina != null && server.equals(paginaServidor)) {
            web = pagina;
            paginaContexto.setBaseContext(this);
            if (web.getParent() instanceof ViewGroup) ((ViewGroup) web.getParent()).removeView(web);
            if (corPagina != null) pintarFaixas(corPagina);
            show(web);
            return;
        }
        closeWeb();
        paginaContexto = new MutableContextWrapper(this);
        paginaServidor = server;
        web = new WebView(paginaContexto);
        pagina = web;
        web.setBackgroundColor(getColor(R.color.fundo));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUserAgentString(settings.getUserAgentString() + " IACHAT-Android");
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);

        web.setWebViewClient(new Navegacao());
        web.setWebChromeClient(new Permissoes());
        web.addJavascriptInterface(new Ponte(), "IaChatNativo");
        show(web);
        web.loadUrl(server);
    }

    /** Links off the owner's server open in the browser. Static: the page may outlive this window. */
    private static final class Navegacao extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (doServidor(request.getUrl())) return false;
            try {
                view.getContext().startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (RuntimeException ignored) {
            }
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            MainActivity tela = atual.get();
            if (request.isForMainFrame() && tela != null && tela.web == view) tela.showOffline();
        }
    }

    private static final class Permissoes extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            // Only the owner's own server may use the microphone or the camera.
            MainActivity tela = atual.get();
            if (!doServidor(request.getOrigin())) {
                request.deny();
                return;
            }
            if (tela != null) {
                tela.pedirMidia(request);
                return;
            }
            // No window (a call by voice with the app closed): only what he already allowed, never a new ask.
            boolean liberado = app != null;
            for (String resource : request.getResources()) {
                String permissao = PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource) ? Manifest.permission.RECORD_AUDIO
                    : PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource) ? Manifest.permission.CAMERA : null;
                if (permissao == null || app == null || app.checkSelfPermission(permissao) != PackageManager.PERMISSION_GRANTED) liberado = false;
            }
            if (liberado) request.grant(request.getResources());
            else request.deny();
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            MainActivity tela = atual.get();
            return tela != null && tela.escolherArquivo(callback, params);
        }
    }

    private void pedirMidia(PermissionRequest request) {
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

    private boolean escolherArquivo(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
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
        principal.post(() -> {
            if (pagina == null) return;
            pagina.evaluateJavascript("window.dispatchEvent(new CustomEvent('iachat-nativo',{detail:" + JSONObject.quote(acao) + "}))", null);
        });
    }

    private static Integer corPagina;

    /** The strips by the clock and under the page show the window behind the page: same color as the page. */
    @SuppressWarnings("deprecation")
    private void pintarFaixas(int cor) {
        corPagina = cor;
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

    private static boolean pedidoAviso = false;

    /** Without this permission (Android 13+) the call still works with the screen off, but the island can't show. */
    private void pedirAvisos() {
        if (pedidoAviso || android.os.Build.VERSION.SDK_INT < 33 || isFinishing()) return;
        pedidoAviso = true;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, ASK_NOTIFY);
        }
    }

    /**
     * The page tells the phone when a call opens, changes or ends (src/lib/native-call.ts). Only the owner's server may:
     * every call checks the address the page shows now. Static: the page may outlive the window that made it.
     */
    private static final class Ponte {
        @JavascriptInterface
        public void ligacao(String json) {
            principal.post(() -> {
                if (!daPagina() || app == null) return;
                try {
                    JSONObject j = new JSONObject(json);
                    String titulo = j.optString("titulo", "IA-CHAT");
                    if (titulo.length() > 60) titulo = titulo.substring(0, 60);
                    String texto = j.optString("texto", "");
                    if (texto.length() > 140) texto = texto.substring(0, 140);
                    MainActivity tela = atual.get();
                    if (tela != null) tela.pedirAvisos();
                    String curto = j.optString("curto", "");
                    if (curto.length() > 16) curto = curto.substring(0, 16);
                    Ligacao.mostrar(app, titulo, texto, curto, j.optBoolean("falando"), j.optBoolean("mudo"), j.optBoolean("chatOn"));
                } catch (Exception ignorado) {
                }
            });
        }

        /** The page's ground (its theme): the strips by the clock and under the page take the same color. */
        @JavascriptInterface
        public void cor(String hex) {
            principal.post(() -> {
                MainActivity tela = atual.get();
                if (!daPagina() || tela == null || hex == null || !hex.matches("#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3}")) return;
                try {
                    tela.pintarFaixas(Color.parseColor(hex.length() == 4
                        ? "#" + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2) + hex.charAt(3) + hex.charAt(3)
                        : hex));
                } catch (RuntimeException ignorado) {
                }
            });
        }

        @JavascriptInterface
        public void fim() {
            principal.post(() -> {
                if (!daPagina()) return;
                if (app != null) Ligacao.parar(app);
                // The call is over, nothing listens and no window shows the page: let it go, nothing stays in memory.
                if (atual.get() == null && !Ligacao.mantem()) soltarPagina();
            });
        }

        /** The ear ("chamar pela voz") is listening or not: the phone keeps listening with the window closed. */
        @JavascriptInterface
        public void ouvindo(boolean ligado) {
            principal.post(() -> {
                if (!daPagina() || app == null) return;
                Ligacao.escutar(app, ligado);
                if (ligado) {
                    MainActivity tela = atual.get();
                    if (tela != null) tela.pedirAvisos();
                } else if (atual.get() == null && !Ligacao.mantem()) {
                    soltarPagina();
                }
            });
        }

        /** The face of the bot the island shows: a small PNG in base64 and its unique name, or "" for the app's mascot. */
        @JavascriptInterface
        public void rosto(String base64, String chave) {
            principal.post(() -> {
                if (!daPagina() || app == null) return;
                Bitmap foto = null;
                String nome = chave == null ? "" : chave;
                if (base64 != null && !base64.isEmpty() && base64.length() <= 400_000 && nome.matches("[a-z0-9_]{1,40}")) {
                    try {
                        byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                        foto = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                    } catch (Exception ignorado) {
                        foto = null;
                    }
                }
                Ligacao.rosto(app, foto, nome);
            });
        }

        /** A bot is working ({"titulo","texto"}), or none is (empty): the island shows it, with the window closed too. */
        @JavascriptInterface
        public void trabalho(String json) {
            principal.post(() -> {
                if (!daPagina() || app == null) return;
                String titulo = "";
                String texto = "";
                String curto = "";
                try {
                    if (json != null && !json.isEmpty()) {
                        JSONObject j = new JSONObject(json);
                        titulo = j.optString("titulo", "");
                        texto = j.optString("texto", "");
                        curto = j.optString("curto", "");
                    }
                } catch (Exception ignorado) {
                }
                if (titulo.length() > 60) titulo = titulo.substring(0, 60);
                if (texto.length() > 140) texto = texto.substring(0, 140);
                if (curto.length() > 16) curto = curto.substring(0, 16);
                Ligacao.trabalho(app, titulo, texto, curto);
                if (!titulo.isEmpty()) {
                    MainActivity tela = atual.get();
                    if (tela != null) tela.pedirAvisos();
                } else if (atual.get() == null && !Ligacao.mantem()) {
                    soltarPagina();
                }
            });
        }

        private static boolean daPagina() {
            String url = pagina == null ? null : pagina.getUrl();
            return url != null && doServidor(Uri.parse(url));
        }
    }

    @Override
    protected void onDestroy() {
        if (atual.get() == this) atual = new WeakReference<>(null);
        if (pagina != null && pagina == web && Ligacao.mantem()) {
            // The window closes during a call, while the ear listens or a bot works: the page goes on behind the notification.
            if (web.getParent() instanceof ViewGroup) ((ViewGroup) web.getParent()).removeView(web);
            paginaContexto.setBaseContext(getApplicationContext());
            web = null;
        } else if (pagina == web) {
            closeWeb();
        }
        super.onDestroy();
    }
}
