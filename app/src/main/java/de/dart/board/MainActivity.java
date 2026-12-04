package de.dart.board;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.widget.Button;
import android.widget.Toast;
import com.google.zxing.integration.android.IntentIntegrator;
import com.google.zxing.integration.android.IntentResult;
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
import android.widget.EditText;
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
    private AlertDialog curDlg;
    private EditText curHost, curBoard, curPin;
    private boolean scanning = false;
    private android.webkit.ValueCallback<Uri[]> fileCb = null;
    private static final int REQ_FILE = 4711;
    private static final int REQ_CAM = 4711;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        sp = getSharedPreferences("dart", Context.MODE_PRIVATE);
        // Absturz merken und beim naechsten Start anzeigen (zur Fehlersuche)
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            @Override public void uncaughtException(Thread t, Throwable ex) {
                try {
                    java.io.StringWriter sw = new java.io.StringWriter(); ex.printStackTrace(new java.io.PrintWriter(sw));
                    String st = sw.toString(); if (st.length() > 1500) st = st.substring(0, 1500);
                    getSharedPreferences("dart", Context.MODE_PRIVATE).edit().putString("crash", st).commit();
                } catch (Throwable ignored) { }
                if (prev != null) prev.uncaughtException(t, ex);
            }
        });
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        // Einstellungen: 5x schnell in eine der oberen Ecken tippen (je ca. 2 x 2 cm)
        int sz = (int) (130 * getResources().getDisplayMetrics().density);
        View.OnTouchListener tapper = new View.OnTouchListener() {
            @Override public boolean onTouch(View v, MotionEvent e) {
                if (e.getAction() == MotionEvent.ACTION_DOWN) {
                    long now = System.currentTimeMillis();
                    if (now - firstTap > 4000) { taps = 0; firstTap = now; }
                    taps++;
                    if (taps >= 5) { taps = 0; showSettings(); }
                    else if (taps >= 2) Toast.makeText(MainActivity.this, "Einstellungen: noch " + (5 - taps) + "x tippen", Toast.LENGTH_SHORT).show();
                }
                return true;
            }
        };
        for (int g : new int[]{Gravity.TOP | Gravity.END, Gravity.TOP | Gravity.START}) {
            View corner = new View(this);
            root.addView(corner, new FrameLayout.LayoutParams(sz, sz, g));
            corner.setOnTouchListener(tapper);
        }
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(s.getUserAgentString() + " DartTurnierApp/" + BuildConfig.MODE);
        web.addJavascriptInterface(new AppBridge(), "DartApp");
        // Dateiauswahl fuer <input type=file> (Excel-Import, Walk-on-Lieder, Logo, Sicherung laden)
        web.setWebChromeClient(new android.webkit.WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, android.webkit.ValueCallback<Uri[]> cb, FileChooserParams fp) {
                if (fileCb != null) { try { fileCb.onReceiveValue(null); } catch (Exception ignored) { } }
                fileCb = cb;
                try {
                    Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType("*/*");
                    if (fp != null && fp.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    scanning = true;
                    if (BuildConfig.MODE == 0 && android.os.Build.VERSION.SDK_INT >= 21) { try { stopLockTask(); } catch (Exception ignored) { } }
                    startActivityForResult(Intent.createChooser(i, "Datei auswaehlen"), REQ_FILE);
                    return true;
                } catch (Exception e) {
                    scanning = false; fileCb = null;
                    Toast.makeText(MainActivity.this, "Keine Dateiauswahl auf diesem Geraet gefunden.", Toast.LENGTH_LONG).show();
                    return false;
                }
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r != null && r.isForMainFrame()) showOffline();
            }
        });

        String crash = sp.getString("crash", "");
        if (!crash.isEmpty()) {
            sp.edit().remove("crash").apply();
            new AlertDialog.Builder(this).setTitle("Die App ist beim letzten Mal abgestuerzt")
                .setMessage("Bitte diesen Text abfotografieren und weitergeben:\n\n" + crash)
                .setPositiveButton("OK", null).show();
        }
        if (handleLink(getIntent())) return;
        if (sp.getString("host", "").isEmpty()) showSettings(); else load();
    }

    private String targetUrl() {
        String host = sp.getString("host", "").trim();
        host = host.replaceFirst("^https?://", "").replaceAll("/.*$", "");
        if (!host.contains(":")) host += ":8080";
        String pin = sp.getString("pin", "");
        int mode = BuildConfig.MODE;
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
                + "<h1>Server nicht erreichbar</h1><p>Ansicht: " + (BuildConfig.MODE == 1 ? "Turnierleitung" : BuildConfig.MODE == 2 ? "Beamer" : "Board " + sp.getInt("board", 1))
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
        final EditText host = field(box, "Server-Adresse (z. B. 192.168.178.20 oder 192.168.178.20:8080)",
                sp.getString("host", ""), InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        final EditText board = BuildConfig.MODE == 0 ? field(box, "Board-Nummer (1 bis 8)",
                String.valueOf(sp.getInt("board", 1)), InputType.TYPE_CLASS_NUMBER) : null;
        final EditText pin = field(box, BuildConfig.MODE == 0 ? "Board-PIN" : "Admin-PIN (Turnierleitung)", sp.getString("pin", ""), InputType.TYPE_CLASS_TEXT);

        curHost = host; curBoard = board; curPin = pin;
        Button scan = new Button(this);
        scan.setText("QR-Code scannen (aus der Turnierleitung)");
        scan.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { startScan(); }
        });
        box.addView(scan);
        AlertDialog.Builder d = new AlertDialog.Builder(this);
        d.setTitle("Einstellungen");
        d.setView(box);
        d.setCancelable(!sp.getString("host", "").isEmpty());
        d.setPositiveButton("Speichern", null);
        if (!sp.getString("host", "").isEmpty()) d.setNegativeButton("Abbrechen", null);
        final AlertDialog dlg = d.create();
        curDlg = dlg;
        dlg.setOnDismissListener(new android.content.DialogInterface.OnDismissListener() {
            @Override public void onDismiss(android.content.DialogInterface x) { dialogOpen = false; }
        });
        dlg.show();
        dlg.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                String hs = host.getText().toString().trim();
                int bn;
                try { bn = board == null ? 1 : Integer.parseInt(board.getText().toString().trim()); } catch (Exception e) { bn = 0; }
                int md = BuildConfig.MODE;
                if (hs.isEmpty() || bn < 1 || bn > 99) { host.setError("Adresse und Board 1-99 angeben"); return; }
                sp.edit().putString("host", hs).putInt("board", bn).putInt("mode", md).putString("pin", pin.getText().toString().trim()).apply();
                dlg.dismiss();
                load();
            }
        });
    }

    // Akkustand fuer die Turnierleitung (Chrome gibt ihn ueber HTTP nicht heraus)
    public class AppBridge {
        // Drucken (KO-Baum, Spielplan, Walk-on-Liste) ueber den Android-Druckdienst
        @android.webkit.JavascriptInterface
        public void print(final String title) {
            runOnUiThread(() -> {
                try {
                    String n = (title == null || title.trim().isEmpty()) ? "Dart-Turnier" : title.trim();
                    android.print.PrintManager pm = (android.print.PrintManager) getSystemService(Context.PRINT_SERVICE);
                    pm.print(n, web.createPrintDocumentAdapter(n), new android.print.PrintAttributes.Builder().build());
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Drucken nicht moeglich: " + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            });
        }
        // Datei im Download-Ordner speichern (z.B. Sicherung herunterladen)
        @android.webkit.JavascriptInterface
        public String saveFile(String name, String mime, String b64) {
            try {
                byte[] data = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
                String n = (name == null ? "datei" : name).replaceAll("[\\\\/:*?\"<>|]", "_");
                if (android.os.Build.VERSION.SDK_INT >= 29) {
                    android.content.ContentValues cv = new android.content.ContentValues();
                    cv.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, n);
                    cv.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
                    cv.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS);
                    Uri u = getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (u == null) return "FEHLER";
                    try (java.io.OutputStream o = getContentResolver().openOutputStream(u)) { o.write(data); }
                    return "Gespeichert im Ordner Download: " + n;
                } else {
                    java.io.File d = getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS);
                    if (d == null) return "FEHLER";
                    d.mkdirs();
                    java.io.File f = new java.io.File(d, n);
                    try (java.io.FileOutputStream o = new java.io.FileOutputStream(f)) { o.write(data); }
                    return "Gespeichert: " + f.getAbsolutePath();
                }
            } catch (Exception e) { return "FEHLER: " + e.getMessage(); }
        }
        @android.webkit.JavascriptInterface
        public String battery() {
            try {
                Intent i = registerReceiver(null, new android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED));
                if (i == null) return "";
                int lvl = i.getIntExtra(android.os.BatteryManager.EXTRA_LEVEL, -1), sc = i.getIntExtra(android.os.BatteryManager.EXTRA_SCALE, 100);
                int st = i.getIntExtra(android.os.BatteryManager.EXTRA_STATUS, -1), pl = i.getIntExtra(android.os.BatteryManager.EXTRA_PLUGGED, 0);
                boolean chg = pl != 0 || st == android.os.BatteryManager.BATTERY_STATUS_CHARGING || st == android.os.BatteryManager.BATTERY_STATUS_FULL;
                if (lvl < 0 || sc <= 0) return "";
                return "{\"level\":" + Math.round(lvl * 100f / sc) + ",\"charging\":" + chg + "}";
            } catch (Exception e) { return ""; }
        }
    }

    // Einrichtung ueber Link aus dem Browser (Knopf "In der App oeffnen" auf der Board-Seite)
    private boolean handleLink(Intent in) {
        try {
            if (in == null || !Intent.ACTION_VIEW.equals(in.getAction()) || in.getData() == null) return false;
            Uri u = in.getData();
            String hs = u.getQueryParameter("h");
            if (hs == null || hs.trim().isEmpty()) return false;
            int bn = sp.getInt("board", 1);
            try { String b = u.getQueryParameter("b"); if (b != null) bn = Integer.parseInt(b.trim()); } catch (Exception ignored) { }
            String pin = u.getQueryParameter("p");
            SharedPreferences.Editor ed = sp.edit().putString("host", hs.trim()).putInt("board", bn).putInt("mode", BuildConfig.MODE);
            if (pin != null && !pin.isEmpty()) ed.putString("pin", pin.trim());
            ed.apply();
            if (curDlg != null && curDlg.isShowing()) { try { curDlg.dismiss(); } catch (Exception ignored) { } }
            setIntent(new Intent());
            Toast.makeText(this, BuildConfig.MODE == 0 ? "Eingerichtet: Board " + bn + " (" + hs + ")" : "Eingerichtet: Turnierleitung (" + hs + ")", Toast.LENGTH_LONG).show();
            load();
            return true;
        } catch (Exception e) { return false; }
    }

    @Override
    protected void onNewIntent(Intent in) {
        super.onNewIntent(in);
        handleLink(in);
    }

    private void startScan() {
        if (android.os.Build.VERSION.SDK_INT >= 23 && checkSelfPermission(android.Manifest.permission.CAMERA) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.CAMERA}, REQ_CAM);
            return;
        }
        try {
            scanning = true;
            if (BuildConfig.MODE == 0 && android.os.Build.VERSION.SDK_INT >= 21) { try { stopLockTask(); } catch (Exception ignored) { } }
            IntentIntegrator ii = new IntentIntegrator(MainActivity.this);
            ii.setDesiredBarcodeFormats(IntentIntegrator.QR_CODE);
            ii.setPrompt("QR-Code der Turnierleitung scannen (Werkzeuge > Boards und Tablets)");
            ii.setBeepEnabled(false);
            ii.setOrientationLocked(false);
            ii.initiateScan();
        } catch (Throwable e) {
            scanning = false;
            new AlertDialog.Builder(this).setTitle("Scanner konnte nicht starten")
                .setMessage(e.toString() + "\n\nBitte Adresse, Board und PIN von Hand eintragen.")
                .setPositiveButton("OK", null).show();
        }
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] res) {
        super.onRequestPermissionsResult(req, perms, res);
        if (req != REQ_CAM) return;
        if (res.length > 0 && res[0] == android.content.pm.PackageManager.PERMISSION_GRANTED) startScan();
        else Toast.makeText(this, "Ohne Kamera-Erlaubnis kein Scannen. Bitte Adresse, Board und PIN von Hand eintragen.", Toast.LENGTH_LONG).show();
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        scanning = false;
        if (req == REQ_FILE) {
            Uri[] out = null;
            if (res == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount(); out = new Uri[n];
                    for (int k = 0; k < n; k++) out[k] = data.getClipData().getItemAt(k).getUri();
                } else if (data.getData() != null) out = new Uri[]{data.getData()};
            }
            if (fileCb != null) { try { fileCb.onReceiveValue(out); } catch (Exception ignored) { } }
            fileCb = null;
            return;
        }
        IntentResult r = IntentIntegrator.parseActivityResult(req, res, data);
        if (r == null) { super.onActivityResult(req, res, data); return; }
        String txt = r.getContents();
        if (txt == null) return;
        try {
            Uri u = Uri.parse(txt.trim());
            String auth = u.getAuthority();
            if (auth == null || auth.isEmpty() || (u.getScheme() != null && !u.getScheme().startsWith("http"))) throw new Exception();
            String pin = u.getQueryParameter("pin");
            int bn = sp.getInt("board", 1);
            java.util.List<String> seg = u.getPathSegments();
            if (BuildConfig.MODE == 0 && seg.size() >= 2 && seg.get(0).equals("board")) {
                try { bn = Integer.parseInt(seg.get(1)); } catch (Exception ignored) { }
            }
            SharedPreferences.Editor ed = sp.edit().putString("host", auth).putInt("board", bn);
            if (pin != null && !pin.isEmpty()) ed.putString("pin", pin);
            ed.apply();
            if (curDlg != null) { try { curDlg.dismiss(); } catch (Exception ignored) { } }
            Toast.makeText(this, "Gespeichert: " + auth + (BuildConfig.MODE == 0 ? " / Board " + bn : ""), Toast.LENGTH_LONG).show();
            load();
        } catch (Exception e) {
            Toast.makeText(this, "Das ist kein Turnier-QR-Code.", Toast.LENGTH_LONG).show();
        }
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
        if (BuildConfig.MODE == 0 && !scanning) { try { startLockTask(); } catch (Exception ignored) { } }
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
