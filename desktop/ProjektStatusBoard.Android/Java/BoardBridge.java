package at.projektstatusboard;

import android.webkit.JavascriptInterface;

/** Einziger Zugang der Web-Oberfläche zur App: window.BoardAndroid.post(json). Die Verarbeitung steht in Bridge.cs. */
public abstract class BoardBridge {
    @JavascriptInterface
    public final void post(String message) {
        onMessage(message);
    }

    public abstract void onMessage(String message);
}
