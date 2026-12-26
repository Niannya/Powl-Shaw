package com.powlshaw.app

import android.content.Intent
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.view.ActionMode
import android.view.KeyEvent
import android.view.inputmethod.InputMethodManager
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
    private val audioManager by lazy { getSystemService(AudioManager::class.java) }
    private val inputMethod by lazy { getSystemService(InputMethodManager::class.java) }
    private var volumeTurnView: WebView? = null
    private var volumeTurnEnabled = false
    private var volumeTurnBlocked = false
    private var selectionReader: WebView? = null
    // Every action mode blocks volume turns. Only reader selections belong to us.
    private var activeActionMode: ActionMode? = null
    private var webActionMode: ActionMode? = null
    private val capturedKeys = mutableMapOf<Int, Long>()

    fun setSelectionMenuSuppressed(reader: WebView?) {
        if (selectionReader === reader) return
        selectionReader = reader
        val previous = webActionMode
        // finish() may synchronously call onActionModeFinished.
        webActionMode = null
        if (activeActionMode === previous) activeActionMode = null
        previous?.finish()
    }

    override fun onActionModeStarted(mode: ActionMode?) {
        super.onActionModeStarted(mode)
        activeActionMode = mode
        val web = selectionReader ?: return
        if (mode == null || currentFocus !== web || !web.isAttachedToWindow ||
            !hasWindowFocus() || !imeIdle(web) || web.onCheckIsTextEditor()) return
        // A hardware keyboard can leave the IME hidden while an input is being edited.
        val menu = mode.menu
        if (menu.findItem(android.R.id.cut)?.isVisible == true ||
            menu.findItem(android.R.id.paste)?.isVisible == true) return
        webActionMode = mode
        // Preserve the selection handles until the reader releases this mode.
        menu.clear()
    }

    override fun onActionModeFinished(mode: ActionMode?) {
        if (activeActionMode === mode) activeActionMode = null
        if (webActionMode === mode) webActionMode = null
        super.onActionModeFinished(mode)
    }

    fun setVolumeTurn(view: WebView?, enabled: Boolean? = null, blocked: Boolean? = null) {
        enabled?.let { volumeTurnEnabled = it }
        blocked?.let { volumeTurnBlocked = it }
        val target = if (volumeTurnEnabled && !volumeTurnBlocked) view else null
        if (target !== volumeTurnView) capturedKeys.clear()
        volumeTurnView = target
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) capturedKeys.clear()
    }

    private fun imeIdle(view: WebView): Boolean {
        val insets = ViewCompat.getRootWindowInsets(view) ?: return false
        val ime = WindowInsetsCompat.Type.ime()
        return !insets.isVisible(ime) && insets.getInsets(ime).bottom == 0 &&
            inputMethod?.isAcceptingText != true
    }

    private fun canTurn(view: WebView): Boolean {
        if (!hasWindowFocus() || !view.hasWindowFocus() || !view.isAttachedToWindow || !view.isShown) {
            return false
        }
        if (activeActionMode != null || !imeIdle(view) || view.onCheckIsTextEditor()) return false

        val audio = audioManager ?: return false
        return runCatching {
            when (audio.mode) {
                AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION,
                AudioManager.MODE_RINGTONE -> false
                else -> !audio.isMusicActive && (Build.VERSION.SDK_INT < 26 ||
                    audio.activePlaybackConfigurations.isEmpty())
            }
        }.getOrDefault(false)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val view = volumeTurnView
        val direction = when (event.keyCode) {
            KeyEvent.KEYCODE_VOLUME_UP -> "up"
            KeyEvent.KEYCODE_VOLUME_DOWN -> "down"
            else -> return super.dispatchKeyEvent(event)
        }
        if (view == null || event.isCanceled || !canTurn(view)) {
            capturedKeys.remove(event.keyCode)
            return super.dispatchKeyEvent(event)
        }
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            capturedKeys[event.keyCode] = event.downTime
            view.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('ps-native-volume-key', { detail: { direction: '$direction' } }))",
                null
            )
            return true
        }
        // Never swallow a repeat or release if the system received the initial down.
        val captured = capturedKeys[event.keyCode] == event.downTime
        if (event.action == KeyEvent.ACTION_UP) capturedKeys.remove(event.keyCode)
        return captured || super.dispatchKeyEvent(event)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        if (savedInstanceState == null) SystemChromePlugin.captureOAuth(intent)
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        SystemChromePlugin.prepare(window)
    }

    override fun onNewIntent(intent: Intent) {
        setIntent(intent)
        // Store before Tauri forwards the intent, even if plugin registration is still pending.
        SystemChromePlugin.captureOAuth(intent)
        super.onNewIntent(intent)
    }
}
