package com.mathias.iachat;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Mute, Pause/Hang up, Ocultar and Stop listening tapped on the island or the notification, with the screen off or the app in the background. */
public class AcaoReceptor extends BroadcastReceiver {
    static final String DESLIGAR = "com.mathias.iachat.DESLIGAR";
    static final String MUDO = "com.mathias.iachat.MUDO";
    static final String PARAR_ESCUTA = "com.mathias.iachat.PARAR_ESCUTA";
    static final String OCULTAR = "com.mathias.iachat.OCULTAR";

    static PendingIntent acao(Context c, String nome, int codigo) {
        Intent i = new Intent(c, AcaoReceptor.class).setAction(nome);
        return PendingIntent.getBroadcast(c, codigo, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Hang up works even if the page doesn't answer: the service, its locks and the notification go at once. */
    static void desligar(Context c) {
        MainActivity.mandarParaPagina("desligar");
        Ligacao.parar(c);
        MainActivity.soltarDepoisSeSemJanela();
    }

    @Override
    public void onReceive(Context c, Intent i) {
        String a = i.getAction();
        if (DESLIGAR.equals(a)) desligar(c);
        else if (MUDO.equals(a)) MainActivity.mandarParaPagina("mudo");
        else if (OCULTAR.equals(a)) {
            // The work's notification goes when he asks; the bot keeps working on the server.
            Ligacao.ocultarTrabalho(c);
            MainActivity.soltarDepoisSeSemJanela();
        } else if (PARAR_ESCUTA.equals(a)) {
            // Stops even if the page doesn't answer; the page turns its ear off too.
            MainActivity.mandarParaPagina("parar-escuta");
            Ligacao.escutar(c, false);
            MainActivity.soltarDepoisSeSemJanela();
        }
    }
}
