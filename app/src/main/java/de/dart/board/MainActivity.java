package de.dart.board;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.ArrayAdapter;
import android.widget.EditText;
import android.widget.Spinner;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.net.URLEncoder;

/**
 * Dart-Turnier-App: zeigt Board-Seite, Turnierleitung oder Beamer-Ansicht des Turnier-Servers im Vollbild.
 * Einstellungen (Server, Board, PIN) oeffnen: 5x schnell oben rechts in die Ecke tippen.
 */
public class MainActivity extends Activity {
    private WebView web;
    private SharedPreferences sp;
    private final Handler h = new Handler(Looper.getMainLooper());
    private final Runnable retry = new Runnable() { @Override public void run() { load(); } };
    private int taps = 0;
    private long firstTap = 0;
    private boolean dialogOpen = false;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        sp = getSharedPreferences("dart", Context.MODE_PRIVATE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        View corner = new View(this);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(160, 160, Gravity.TOP | Gravity.END);
        root.addView(corner, lp);
        corner.setOnTouchListener(new View.OnTouchListener() {
            @Override public boolean onTouch(View v, MotionEvent e) {
                if (e.getAction() == MotionEvent.ACTION_DOWN) {
                    long now = System.currentTimeMillis();
                    if (now - firstTap > 4000) { taps = 0; firstTap = now; }
                    taps++;
                    if (taps >= 5) { taps = 0; showSettings(); }
                }
                return true;
            }
        });
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r != null && r.isForMainFrame()) showOffline();
            }
        });

        if (sp.getString("host", "").isEmpty()) showSettings(); else load();
    }

    private String targetUrl() {
        String host = sp.getString("host", "").trim();
        host = host.replaceFirst("^https?://", "").replaceAll("/.*$", "");
        if (!host.contains(":")) host += ":8080";
        String pin = sp.getString("pin", "");
        int mode = sp.getInt("mode", 0);
        String url = "http://" + host + (mode == 1 ? "/admin" : mode == 2 ? "/beamer" : "/board/" + sp.getInt("board", 1));
        try { if (mode != 2 && !pin.isEmpty()) url += "?pin=" + URLEncoder.encode(pin, "UTF-8"); } catch (Exception ignored) { }
        return url;
    }

    private void load() {
        h.removeCallbacks(retry);
        if (sp.getString("host", "").isEmpty()) return;
        web.loadUrl(targetUrl());
    }

    private void showOffline() {
        String html = "<html><body style='background:#111;color:#eee;font-family:sans-serif;text-align:center;padding-top:20vh'>"
                + "<h1>Server nicht erreichbar</h1><p>Ansicht: " + (sp.getInt("mode", 0) == 1 ? "Turnierleitung" : sp.getInt("mode", 0) == 2 ? "Beamer" : "Board " + sp.getInt("board", 1))
                + " &ndash; neuer Versuch in 5 Sekunden ...</p><p style='color:#888'>Gleiches WLAN? Server am PC gestartet?</p></body></html>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
        h.removeCallbacks(retry);
        h.postDelayed(retry, 5000);
    }

    private EditText field(LinearLayout box, String label, String value, int type) {
        TextView t = new TextView(this);
        t.setText(label);
        box.addView(t);
        EditText e = new EditText(this);
        e.setInputType(type);
        e.setSingleLine(true);
        e.setText(value);
        box.addView(e);
        return e;
    }

    private void showSettings() {
        if (dialogOpen) return;
        dialogOpen = true;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(48, 24, 48, 0);
        TextView mt = new TextView(this);
        mt.setText("Ansicht");
        box.addView(mt);
        final Spinner mode = new Spinner(this);
        mode.setAdapter(new ArrayAdapter<String>(this, android.R.layout.simple_spinner_dropdown_item,
                new String[] { "Board (Tablet am Board)", "Turnierleitung (Admin)", "Beamer / Livestand" }));
        mode.setSelection(sp.getInt("mode", 0));
        box.addView(mode);
        final EditText host = field(box, "Server-Adresse (z. B. 192.168.178.20 oder 192.168.178.20:8080)",
                sp.getString("host", ""), InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        final EditText board = field(box, "Board-Nummer (nur bei Ansicht Board)",
                String.valueOf(sp.getInt("board", 1)), InputType.TYPE_CLASS_NUMBER);
        final EditText pin = field(box, "PIN (Board-PIN bzw. Admin-PIN der Turnierleitung)", sp.getString("pin", ""), InputType.TYPE_CLASS_TEXT);

        AlertDialog.Builder d = new AlertDialog.Builder(this);
        d.setTitle("Einstellungen");
        d.setView(box);
        d.setCancelable(!sp.getString("host", "").isEmpty());
        d.setPositiveButton("Speichern", null);
        if (!sp.getString("host", "").isEmpty()) d.setNegativeButton("Abbrechen", null);
        final AlertDialog dlg = d.create();
        dlg.setOnDismissListener(new android.content.DialogInterface.OnDismissListener() {
            @Override public void onDismiss(android.content.DialogInterface x) { dialogOpen = false; }
        });
        dlg.show();
        dlg.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                String hs = host.getText().toString().trim();
                int bn;
                try { bn = Integer.parseInt(board.getText().toString().trim()); } catch (Exception e) { bn = 0; }
                int md = mode.getSelectedItemPosition();
                if (md != 0 && bn < 1) bn = 1;
                if (hs.isEmpty() || bn < 1 || bn > 99) { host.setError("Adresse und Board 1-99 angeben"); return; }
                sp.edit().putString("host", hs).putInt("board", bn).putInt("mode", md).putString("pin", pin.getText().toString().trim()).apply();
                dlg.dismiss();
                load();
            }
        });
    }

    private void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override
    protected void onResume() {
        super.onResume();
        immersive();
        if (sp.getInt("mode", 0) == 0) { try { startLockTask(); } catch (Exception ignored) { } }
        web.onResume();
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
    }

    @Override
    public void onWindowFocusChanged(boolean f) {
        super.onWindowFocusChanged(f);
        if (f) immersive();
    }

    @Override
    public void onBackPressed() { /* absichtlich nichts tun: Seite nicht versehentlich verlassen */ }

    @Override
    protected void onDestroy() {
        h.removeCallbacks(retry);
        super.onDestroy();
    }
}
