package com.mathias.iachat;

import android.app.Notification;
import android.app.PendingIntent;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The real island, drawn by the system from the call's notification (never a window that imitates it). Two ways in the
 * same notification, as in the Central: HyperOS Super Ilha (miui.focus.param, from Xiaomi's guide) and Android 16 Live
 * Updates (the promoted ongoing request). Where neither is allowed the phone shows the normal notification: nothing
 * breaks and nothing pretends.
 */
final class IlhaReal {
    private IlhaReal() { }

    static final class Botao {
        final String nome;
        final String rotulo;
        final PendingIntent toque;

        Botao(String nome, String rotulo, PendingIntent toque) {
            this.nome = nome;
            this.rotulo = rotulo;
            this.toque = toque;
        }
    }

    /** 3 = HyperOS 3 (has the Super Ilha); 0 = not HyperOS. */
    static int protocolo(Context c) {
        try {
            return Settings.System.getInt(c.getContentResolver(), "notification_focus_protocol", 0);
        } catch (RuntimeException e) {
            return 0;
        }
    }

    /** The system's own answer: may this app use the island? null when the phone does not say. */
    static Boolean liberada(Context c) {
        try {
            Bundle pedido = new Bundle();
            pedido.putString("package", c.getPackageName());
            Bundle r = c.getContentResolver().call(Uri.parse("content://miui.statusbar.notification.public"), "canShowFocus", null, pedido);
            return r == null ? null : r.getBoolean("canShowFocus", false);
        } catch (RuntimeException e) {
            return null;
        }
    }

    /**
     * The island stays small, as ZhuLi's (ChatGroup's phone): the bot's own face alone, in the small and the big island.
     * Tapping it opens the notification with the name, what it does and the buttons. `negocio` is "call" or "agente";
     * `curto` is one word for Android 16's chip by the clock. `pic` names the picture shown now (one name per image).
     */
    static Bundle extras(Context c, String negocio, String titulo, String texto, String curto, String pic, Bitmap foto, Botao[] botoes) {
        Bundle e = new Bundle();
        e.putBoolean("android.requestPromotedOngoing", true);
        if (curto != null && !curto.isEmpty()) e.putString("android.shortCriticalText", curto);
        try {
            JSONObject imagem = new JSONObject().put("type", 1).put("pic", pic);
            JSONObject ilha = new JSONObject()
                .put("islandProperty", 1)
                .put("bigIslandArea", new JSONObject().put("imageTextInfoLeft", new JSONObject().put("type", 1).put("picInfo", imagem)))
                .put("smallIslandArea", new JSONObject().put("picInfo", imagem));
            JSONObject p = new JSONObject()
                .put("protocol", 1).put("business", negocio).put("updatable", true).put("enableFloat", false).put("islandFirstFloat", false)
                .put("ticker", titulo).put("tickerPic", pic).put("aodTitle", titulo).put("aodPic", pic)
                .put("param_island", ilha)
                .put("baseInfo", new JSONObject().put("title", titulo).put("content", texto).put("type", 2));
            if (botoes != null && botoes.length > 0) {
                Bundle acoes = new Bundle();
                JSONArray lista = new JSONArray();
                for (Botao b : botoes) {
                    String chave = "miui.focus.action_" + b.nome;
                    acoes.putParcelable(chave, new Notification.Action.Builder(Icon.createWithResource(c, R.drawable.ic_stat_bicho), b.rotulo, b.toque).build());
                    lista.put(new JSONObject().put("action", chave));
                }
                p.put("actions", lista);
                e.putBundle("miui.focus.actions", acoes);
            }
            e.putString("miui.focus.param", new JSONObject().put("param_v2", p).toString());
            Bundle fotos = new Bundle();
            fotos.putParcelable(pic, Icon.createWithBitmap(foto));
            e.putBundle("miui.focus.pics", fotos);
        } catch (Exception ignorado) {
        }
        return e;
    }
}
