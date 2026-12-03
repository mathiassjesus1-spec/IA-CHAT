package com.mathias.iachat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffColorFilter;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.Icon;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

/**
 * A call (a bot's call or Chat on) with the screen off or the app in the background, and the voice wake ("Chat on",
 * "nome on") listening there too. Without this foreground service
 * Android cuts the microphone and may freeze the app. Its notification is the call: the system turns it into the island
 * (HyperOS Super Ilha and the ongoing call chip), with the bot's own face, Mute and Pause (or Hang up).
 *
 * Lessons from ZhuLi and the Central, kept here on purpose:
 * - The island is the system's, drawn from this notification. Never an overlay window that imitates it.
 * - One island: one notification, one owner (this class). Whoever is on the call is decided only here.
 * - Updates go through notify(), never by starting the service again (Android refuses that from the background).
 * - Each picture has its own name: the system keeps pictures by name, so a reused name shows the old picture.
 * - Mute and Hang up work from the notification without the page: Hang up stops this service at once.
 * - Pause or hang up releases everything: the service, the wake locks and the notification.
 * - ZhuLi's (ChatGroup's phone) island, copied on purpose: a plain notification with our own buttons, never the system's
 *   call style (it puts its own hang up there, so "Pausar" never showed, and HyperOS drew it as a text-only call pill);
 *   the island holds the bot's face alone (small); the name, what it does and the buttons open with a tap.
 * - The ear alone (no call, no work) is a hidden notification, never on the island; work can be hidden with Ocultar.
 */
public class Ligacao extends Service {
    // New names on purpose: a channel's importance can't change once made, so the old loud ones are deleted.
    static final String CANAL = "iachat-ilha";
    static final String CANAL_ESCUTA = "iachat-ouvindo";
    private static final String[] CANAIS_VELHOS = { "iachat-ligacao", "iachat-escuta" };
    static final int ID = 4101;
    private static final long MIN_UPDATE_MS = 900;

    private static boolean ativa = false;
    private static boolean escutando = false;
    private static boolean trabalhando = false;
    private static String tituloTrabalho = "";
    private static String textoTrabalho = "";
    private static String curtoTrabalho = "";
    /** He tapped Ocultar on the work: it stays off until that work ends, a bot asks for his yes, or another bot starts. */
    private static boolean trabalhoOculto = false;
    private static String curto = "";
    private static Bitmap silhuetaRosto = null;
    private static long desdeTrabalho = 0;
    /** The face of the bot shown now (its own mascot or picture, drawn by the page), and its unique picture name. */
    private static Bitmap rosto = null;
    private static String rostoNome = "";
    private static boolean rodando = false;
    private static String titulo = "IA-CHAT";
    private static String texto = "";
    private static boolean falando = false;
    private static boolean mudo = false;
    private static boolean chatOn = false;
    private static long desde = 0;
    private static long ultimaAtualizacao = 0;
    private static final Handler principal = new Handler(Looper.getMainLooper());
    private static final Runnable atualizarDepois = Ligacao::atualizarAgora;
    private static Context app;

    private PowerManager.WakeLock cpu;
    private WifiManager.WifiLock wifi;

    static boolean ativa() { return ativa; }

    static boolean escutando() { return escutando; }

    /** A call, the ear or a bot's work is on: the service, and the page behind it, stay. */
    static boolean mantem() { return ativa || escutando || mostraTrabalho(); }

    private static boolean mostraTrabalho() { return trabalhando && !trabalhoOculto; }

    /**
     * A bot is working (or asks for approval, or just finished): the island shows it, with no call. An empty title
     * means no bot is working now.
     */
    static void trabalho(Context c, String novoTitulo, String novoTexto, String novoCurto) {
        app = c.getApplicationContext();
        if (novoTitulo.isEmpty()) {
            boolean estava = mostraTrabalho();
            trabalhando = false;
            trabalhoOculto = false;
            if (!estava || ativa) return;
            servico();
            return;
        }
        boolean mudou = !novoTitulo.equals(tituloTrabalho) || !novoTexto.equals(textoTrabalho);
        // Hidden work comes back for what needs him (an approval) or for another bot's work, not for "terminou".
        if (trabalhoOculto && !novoTitulo.equals(tituloTrabalho) && ("Aprovação".equals(novoCurto) || !"Terminou".equals(novoCurto) && !mesmoBot(novoTitulo, tituloTrabalho))) {
            trabalhoOculto = false;
            tituloTrabalho = novoTitulo;
            textoTrabalho = novoTexto;
            curtoTrabalho = novoCurto;
            servico();
            return;
        }
        tituloTrabalho = novoTitulo;
        textoTrabalho = novoTexto;
        curtoTrabalho = novoCurto;
        if (trabalhoOculto) return;
        if (!trabalhando) {
            trabalhando = true;
            desdeTrabalho = System.currentTimeMillis();
            servico();
            return;
        }
        if (!rodando) servico();
        else if (mudou && !ativa) atualizarAgora();
    }

    private static boolean mesmoBot(String a, String b) {
        int i = a.indexOf(' '), j = b.indexOf(' ');
        return i > 0 && j > 0 && a.substring(0, i).equals(b.substring(0, j));
    }

    /** Ocultar tapped on the work: the notification goes, and the service with it when nothing else needs it. */
    static void ocultarTrabalho(Context c) {
        app = c.getApplicationContext();
        if (!trabalhando || trabalhoOculto) return;
        trabalhoOculto = true;
        servico();
    }

    /**
     * The bot's own face for the island and the notification (ChatGroup's lesson: who works, with its own face). Null
     * goes back to the app's mascot. Each face has its own picture name, so the island never shows a stale one.
     */
    static void rosto(Context c, Bitmap novo, String nome) {
        app = c.getApplicationContext();
        if (novo == null ? rosto == null : nome.equals(rostoNome)) return;
        rosto = novo;
        rostoNome = novo == null ? "" : nome;
        silhuetaRosto = novo == null ? null : silhueta(novo);
        if (rodando && mantem()) atualizarAgora();
    }

    /** The picture the island shows now: the bot's face, else the mascot drawable. */
    static Bitmap imagem(Context c, int recurso) {
        return rosto != null ? rosto : desenhar(c, recurso);
    }

    static String nomeImagem(Context c, int recurso) {
        return "miui.focus.pic_" + (rosto != null ? rostoNome : c.getResources().getResourceEntryName(recurso));
    }

    /** The voice wake is on (or off) in the page: the phone keeps listening with the screen off and the window closed. */
    static void escutar(Context c, boolean ligar) {
        app = c.getApplicationContext();
        if (escutando == ligar) return;
        escutando = ligar;
        servico();
    }

    /** Runs the service while a call or the listening is on, and stops it, its locks and its notification when neither is. */
    private static void servico() {
        if (app == null) return;
        if (!mantem()) {
            principal.removeCallbacks(atualizarDepois);
            rodando = false;
            app.stopService(new Intent(app, Ligacao.class));
            gerente(app).cancel(ID);
            return;
        }
        if (rodando) {
            atualizarAgora();
            if (instancia != null) instancia.segurar();
            return;
        }
        rodando = true;
        try {
            Intent i = new Intent(app, Ligacao.class);
            if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(i); else app.startService(i);
        } catch (RuntimeException recusado) {
            rodando = false;
        }
    }

    private static Ligacao instancia;

    /** The page says a call is open or changed. Starts the service the first time, then only updates the notification. */
    static void mostrar(Context c, String novoTitulo, String novoTexto, String novoCurto, boolean estaFalando, boolean estaMudo, boolean eChatOn) {
        app = c.getApplicationContext();
        curto = novoCurto;
        boolean mudouQuem = !novoTitulo.equals(titulo) || eChatOn != chatOn;
        titulo = novoTitulo;
        texto = novoTexto;
        falando = estaFalando;
        mudo = estaMudo;
        chatOn = eChatOn;
        if (!ativa) {
            desde = System.currentTimeMillis();
            ativa = true;
            servico();
            return;
        }
        if (!rodando) servico();
        else if (mudouQuem) atualizarAgora();
        else atualizar();
    }

    /** The call ended or paused on the page: nothing stays on. */
    static void parar(Context c) {
        app = c.getApplicationContext();
        principal.removeCallbacks(atualizarDepois);
        ativa = false;
        falando = false;
        mudo = false;
        servico();
    }

    /** Mute or speaking changes often: at most about one update a second, the last state always shown. */
    private static void atualizar() {
        long espera = MIN_UPDATE_MS - (SystemClock.elapsedRealtime() - ultimaAtualizacao);
        principal.removeCallbacks(atualizarDepois);
        if (espera <= 0) atualizarAgora();
        else principal.postDelayed(atualizarDepois, espera);
    }

    /** Shows the notification again (after the notification permission arrives). */
    static void renovar() {
        atualizarAgora();
    }

    private static void atualizarAgora() {
        if (!mantem() || app == null) return;
        ultimaAtualizacao = SystemClock.elapsedRealtime();
        try {
            gerente(app).notify(ID, montar(app));
        } catch (RuntimeException ignorado) {
        }
        if (girando() && !girarMarcado) {
            girarMarcado = true;
            principal.postDelayed(girar, GIRO_MS);
        }
    }

    // The island has no words (his ask, 2026-12-03): the bot's face, and while a bot works a little ball turning beside
    // it. The phone draws the island from this notification and can't animate it, so the ball is one character changed a
    // few times a second, only while a bot works and the screen is on.
    private static final String[] BOLINHA = { "\u25D0", "\u25D3", "\u25D1", "\u25D2" };
    private static final long GIRO_MS = 400;
    private static int quadro = 0;
    private static boolean girarMarcado = false;
    private static final Runnable girar = () -> {
        girarMarcado = false;
        if (!girando() || app == null) return;
        quadro = (quadro + 1) % BOLINHA.length;
        boolean telaAcesa = true;
        try { telaAcesa = ((PowerManager) app.getSystemService(Context.POWER_SERVICE)).isInteractive(); } catch (RuntimeException ignorado) { }
        if (telaAcesa) atualizarAgora();
        else { girarMarcado = true; principal.postDelayed(Ligacao.girar, GIRO_MS * 3); }
    };

    /** A bot works now: on its own, or while Chat on listens. */
    private static boolean girando() {
        return rodando && (ativa ? chatOn && texto.contains(" trabalhando") : mostraTrabalho() && !"Terminou".equals(curtoTrabalho) && !"Aprovação".equals(curtoTrabalho));
    }

    private static String bolinha() { return girando() ? BOLINHA[quadro] : ""; }

    static NotificationManager gerente(Context c) {
        return (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
    }

    private static void garantirCanal(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = gerente(c);
        if (nm.getNotificationChannel(CANAL) != null && nm.getNotificationChannel(CANAL_ESCUTA) != null) return;
        for (String velho : CANAIS_VELHOS) {
            try { nm.deleteNotificationChannel(velho); } catch (RuntimeException ignorado) { }
        }
        // Quiet, as ZhuLi's: the island and the notification show it, nothing pops over the screen.
        NotificationChannel canal = new NotificationChannel(CANAL, "Ilha", NotificationManager.IMPORTANCE_LOW);
        canal.setDescription("A ilha: ligação, Chat on e bots trabalhando. Mantém o microfone vivo com a tela apagada.");
        canal.setSound(null, null);
        canal.enableVibration(false);
        canal.setShowBadge(false);
        canal.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(canal);
        // Android needs a notification to keep listening with the screen off: the least visible one (no icon by the clock).
        NotificationChannel escuta = new NotificationChannel(CANAL_ESCUTA, "Chamar pela voz", NotificationManager.IMPORTANCE_MIN);
        escuta.setDescription("Fica escondida enquanto o app ouve \"Chat on\" e \"nome on\" com a tela apagada.");
        escuta.setShowBadge(false);
        nm.createNotificationChannel(escuta);
    }

    /** Listening only: a hidden notification, no island (the island is for calls and work). */
    private static Notification montarEscuta(Context c) {
        garantirCanal(c);
        PendingIntent abrir = PendingIntent.getActivity(c, 43,
            new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, CANAL_ESCUTA) : new Notification.Builder(c);
        return b.setSmallIcon(R.drawable.ic_stat_bicho)
            .setColor(0xFF3B82F6)
            .setContentTitle("Ouvindo")
            .setContentText("Diga \"Chat on\" ou o nome do bot e \"on\"")
            .setContentIntent(abrir)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setPriority(Notification.PRIORITY_MIN)
            .setVisibility(Notification.VISIBILITY_SECRET)
            .addAction(new Notification.Action.Builder(Icon.createWithResource(c, R.drawable.ic_stat_bicho), "Parar de ouvir",
                AcaoReceptor.acao(c, AcaoReceptor.PARAR_ESCUTA, 44)).build())
            .build();
    }

    /**
     * A bot working, no call: the island with the mascot and what it does, and the time since it started. Same channel
     * and same notification as the call (one island, one owner), silent.
     */
    private static Notification montarTrabalho(Context c) {
        garantirCanal(c);
        PendingIntent abrir = PendingIntent.getActivity(c, 45,
            new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        int foto = R.drawable.ic_ilha_bicho;
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, CANAL) : new Notification.Builder(c);
        b.setSmallIcon(iconePequeno(c))
            .setColor(0xFF3B82F6)
            .setContentTitle(tituloTrabalho)
            .setContentText(textoTrabalho)
            .setContentIntent(abrir)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_PROGRESS)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setLargeIcon(Icon.createWithBitmap(imagem(c, foto)))
            .addExtras(IlhaReal.extras(c, "agente", tituloTrabalho, textoTrabalho, bolinha(), nomeImagem(c, foto), imagem(c, foto), new IlhaReal.Botao[] {
                new IlhaReal.Botao("ocultar", "Ocultar", AcaoReceptor.acao(c, AcaoReceptor.OCULTAR, 46)),
            }));
        b.addAction(new Notification.Action.Builder(Icon.createWithResource(c, R.drawable.ic_stat_bicho), "Ocultar",
            AcaoReceptor.acao(c, AcaoReceptor.OCULTAR, 46)).build());
        if (escutando) {
            b.addAction(new Notification.Action.Builder(Icon.createWithResource(c, R.drawable.ic_stat_bicho), "Parar de ouvir",
                AcaoReceptor.acao(c, AcaoReceptor.PARAR_ESCUTA, 44)).build());
        }
        return b.build();
    }

    static Notification montar(Context c) {
        if (!ativa) return mostraTrabalho() ? montarTrabalho(c) : montarEscuta(c);
        garantirCanal(c);
        PendingIntent abrir = PendingIntent.getActivity(c, 40,
            new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent desligar = AcaoReceptor.acao(c, AcaoReceptor.DESLIGAR, 41);
        PendingIntent alternarMudo = AcaoReceptor.acao(c, AcaoReceptor.MUDO, 42);
        String rotuloDesligar = chatOn ? "Pausar" : "Desligar";
        String rotuloMudo = mudo ? "Ativar som" : "Mudo";
        String linha = texto.isEmpty() ? (mudo ? "Microfone desligado" : falando ? "Falando" : "Ouvindo") : texto;
        int foto = falando ? R.drawable.ic_ilha_bicho_fala : R.drawable.ic_ilha_bicho;

        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, CANAL) : new Notification.Builder(c);
        b.setSmallIcon(iconePequeno(c))
            .setColor(0xFF3B82F6)
            .setContentTitle(titulo)
            .setContentText(linha)
            .setContentIntent(abrir)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_CALL)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setLargeIcon(Icon.createWithBitmap(imagem(c, foto)))
            .addExtras(IlhaReal.extras(c, "call", titulo, linha, bolinha(), nomeImagem(c, foto), imagem(c, foto), new IlhaReal.Botao[] {
                new IlhaReal.Botao("mudo", rotuloMudo, alternarMudo),
                new IlhaReal.Botao("desligar", rotuloDesligar, desligar),
            }));
        // Our own buttons, shown as written (ZhuLi): Mudo, and Pausar for Chat on or Desligar for a bot's call.
        b.addAction(new Notification.Action.Builder(Icon.createWithResource(c, R.drawable.ic_stat_bicho), rotuloMudo, alternarMudo).build());
        b.addAction(new Notification.Action.Builder(Icon.createWithResource(c, R.drawable.ic_stat_bicho), rotuloDesligar, desligar).build());
        return b.build();
    }

    /** The icon by the clock: the bot's face in silhouette (ZhuLi), else the app's mascot. */
    private static Icon iconePequeno(Context c) {
        return silhuetaRosto != null ? Icon.createWithBitmap(silhuetaRosto) : Icon.createWithResource(c, R.drawable.ic_stat_bicho);
    }

    /**
     * The face's shape in white, as the status bar wants. A photo fills its whole circle and would be a plain disc: then
     * null, and the app's mascot stays.
     */
    static Bitmap silhueta(Bitmap foto) {
        try {
            int w = foto.getWidth(), h = foto.getHeight();
            int[] px = new int[w * h];
            foto.getPixels(px, 0, w, 0, 0, w, h);
            int cheios = 0;
            for (int v : px) if ((v >>> 24) > 200) cheios++;
            if (cheios == 0 || cheios > px.length * 0.7) return null;
            Bitmap s = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            Paint tinta = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
            tinta.setColorFilter(new PorterDuffColorFilter(Color.WHITE, PorterDuff.Mode.SRC_IN));
            new Canvas(s).drawBitmap(foto, 0, 0, tinta);
            return s;
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** A picture of the mascot, for places that need a bitmap. */
    static Bitmap desenhar(Context c, int recurso) {
        Drawable d = c.getDrawable(recurso);
        int lado = Math.round(96 * c.getResources().getDisplayMetrics().density / 2f);
        Bitmap bitmap = Bitmap.createBitmap(lado, lado, Bitmap.Config.ARGB_8888);
        if (d != null) {
            d.setBounds(0, 0, lado, lado);
            d.draw(new Canvas(bitmap));
        }
        return bitmap;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        app = getApplicationContext();
        instancia = this;
        if (!mantem()) {
            // Hung up before the service started: leave at once.
            stopSelf();
            return START_NOT_STICKY;
        }
        Notification n = montar(this);
        boolean microfone = checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                int tipo = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK | (microfone ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : 0);
                startForeground(ID, n, tipo);
            } else {
                startForeground(ID, n);
            }
        } catch (RuntimeException recusado) {
            try {
                if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                else startForeground(ID, n);
            } catch (RuntimeException deNovo) {
                ativa = false;
                escutando = false;
                trabalhando = false;
                trabalhoOculto = false;
                stopSelf();
                return START_NOT_STICKY;
            }
        }
        ultimaAtualizacao = SystemClock.elapsedRealtime();
        segurar();
        return START_NOT_STICKY;
    }

    /**
     * With the screen off the phone sleeps: the processor stays awake while the call or the listening is on, the Wi-Fi
     * only during a call.
     */
    private void segurar() {
        try {
            PowerManager energia = (PowerManager) getSystemService(POWER_SERVICE);
            if (cpu == null) cpu = energia.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "iachat:ligacao");
            // No time limit: listening can last all day. onDestroy releases it, and the service ends with the call and the ear.
            if (!cpu.isHeld()) cpu.acquire();
        } catch (RuntimeException ignorado) {
        }
        if (!ativa) {
            try { if (wifi != null && wifi.isHeld()) wifi.release(); } catch (RuntimeException ignorado) { }
            return;
        }
        try {
            WifiManager w = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
            int modo = Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
            if (wifi == null) wifi = w.createWifiLock(modo, "iachat:ligacao");
            if (!wifi.isHeld()) wifi.acquire();
        } catch (RuntimeException ignorado) {
        }
    }

    @Override
    public void onDestroy() {
        try { if (cpu != null && cpu.isHeld()) cpu.release(); } catch (RuntimeException ignorado) { }
        try { if (wifi != null && wifi.isHeld()) wifi.release(); } catch (RuntimeException ignorado) { }
        if (instancia == this) instancia = null;
        rodando = false;
        gerente(this).cancel(ID);
        super.onDestroy();
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        // Android 15 limits some service types: end the call cleanly instead of being killed.
        AcaoReceptor.desligar(this);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
