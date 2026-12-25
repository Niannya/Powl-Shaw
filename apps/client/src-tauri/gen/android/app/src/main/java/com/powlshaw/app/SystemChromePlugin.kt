package com.powlshaw.app

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.provider.DocumentsContract
import android.view.Window
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResult
import androidx.core.view.*
import app.tauri.annotation.*
import app.tauri.plugin.*
import org.json.JSONArray

@InvokeArg
class VaultArgs {
    lateinit var op: String
    lateinit var key: String
    var value: String? = null
}

@InvokeArg
class BackInterceptArgs {
    var enabled = false
}

@InvokeArg
class ChromeArgs {
    lateinit var surfaceHex: String
    var isDarkIcons = true
    var hideStatusBar = false
    var revision = 0L
}

@InvokeArg
class PickArgs {
    var folder = false
    var multiple = true
    var persist = false
    var save: String? = null
}

@TauriPlugin
class SystemChromePlugin(private val host: Activity) : Plugin(host) {
    private val store by lazy { LegacySecureStorageBridge(host) }
    private var view: WebView? = null
    private var revision = -1L
    private var hidden = false
    private var picker: PickArgs? = null
    private val backCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            view?.evaluateJavascript("window.dispatchEvent(new CustomEvent('ps-native-back'))", null)
        }
    }

    companion object {
        @Suppress("DEPRECATION")
        fun prepare(window: Window) {
            WindowCompat.setDecorFitsSystemWindows(window, false)
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
            if (Build.VERSION.SDK_INT >= 29) {
                window.isNavigationBarContrastEnforced = false
                window.isStatusBarContrastEnforced = false
            }
        }
    }

    override fun load(webView: WebView) {
        if (view == null) {
            (host as? ComponentActivity)?.let {
                it.onBackPressedDispatcher.addCallback(it, backCallback)
            }
        }
        view = webView
        webView.post {
            prepare(host.window)
            if (revision < 0) {
                val dark = (host.resources.configuration.uiMode and 0x30) == 0x20
                webView.setBackgroundColor(Color.parseColor(if (dark) "#161412" else "#f7f6f3"))
            }
            ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
                publish(insets)
                insets
            }
            ViewCompat.setWindowInsetsAnimationCallback(webView, object :
                WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                override fun onProgress(insets: WindowInsetsCompat,
                    runningAnimations: MutableList<WindowInsetsAnimationCompat>): WindowInsetsCompat {
                    publish(insets)
                    return insets
                }
            })
            ViewCompat.requestApplyInsets(webView)
        }
    }

    override fun onWebViewHistoryChanged(webView: WebView) {
        webView.post { ViewCompat.requestApplyInsets(webView) }
    }

    private fun publish(i: WindowInsetsCompat) {
        val web = view ?: return
        val bars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        val stable = i.getInsetsIgnoringVisibility(bars)
        val live = i.getInsets(bars)
        val gestures = i.getInsets(WindowInsetsCompat.Type.systemGestures())
        val ime = i.getInsets(WindowInsetsCompat.Type.ime())
        val top = if (hidden) i.getInsets(WindowInsetsCompat.Type.displayCutout()).top else stable.top
        val values = listOf(top,stable.right,stable.bottom,stable.left,
            live.top,live.right,live.bottom,live.left,ime.bottom,gestures.left,gestures.right)
        val names = "native-safe-top native-safe-right native-safe-bottom native-safe-left " +
            "live-top live-right live-bottom live-left ime-bottom gesture-left gesture-right"
        web.evaluateJavascript("(()=>{const s=document.documentElement?.style;if(!s)return;" +
            "'$names'.split(' ').forEach((n,i)=>s.setProperty('--ps-'+n," +
            "$values[i]/window.devicePixelRatio+'px'))})()", null)
    }

    @Command
    fun backIntercept(invoke: Invoke) {
        val args = invoke.parseArgs(BackInterceptArgs::class.java)
        host.runOnUiThread {
            backCallback.isEnabled = args.enabled
            invoke.resolve()
        }
    }

    @Command
    fun chrome(invoke: Invoke) {
        val args = invoke.parseArgs(ChromeArgs::class.java)
        host.runOnUiThread {
            try {
                if (args.revision >= revision) {
                    val color = Color.parseColor(args.surfaceHex)
                    val window = host.window
                    val controller = WindowCompat.getInsetsController(window, window.decorView)
                    window.setBackgroundDrawable(ColorDrawable(color))
                    view?.setBackgroundColor(color)
                    controller.isAppearanceLightStatusBars = args.isDarkIcons
                    controller.isAppearanceLightNavigationBars = args.isDarkIcons
                    if (revision < 0 || hidden != args.hideStatusBar) {
                        hidden = args.hideStatusBar
                        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                        if (hidden) controller.hide(WindowInsetsCompat.Type.statusBars())
                        else controller.show(WindowInsetsCompat.Type.statusBars())
                    }
                    revision = args.revision
                    view?.let { ViewCompat.getRootWindowInsets(it)?.let(::publish) }
                }
                invoke.resolve()
            } catch (_: Exception) { invoke.reject("Chrome unavailable") }
        }
    }

    @Command
    fun root(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("path", host.noBackupFilesDir.canonicalPath) })
    }

    @Command
    fun vault(invoke: Invoke) {
        try {
            val value = store.access(invoke.parseArgs(VaultArgs::class.java))
            invoke.resolve(JSObject().apply { put("value", value) })
        } catch (_: Exception) { invoke.reject("Vault unavailable") }
    }

    @Command
    fun pick(invoke: Invoke) {
        val args = invoke.parseArgs(PickArgs::class.java)
        picker = args
        val intent = if (args.save != null) Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            type = "application/octet-stream"
            putExtra(Intent.EXTRA_TITLE, args.save)
        } else if (args.folder) Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            else Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, args.multiple)
            }
        startActivityForResult(invoke, intent, "picked")
    }

    @Command
    fun descriptor(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(VaultArgs::class.java)
            val uri = android.net.Uri.parse(args.key)
            require(uri.scheme == "content")
            val fd = requireNotNull(host.contentResolver.openFileDescriptor(uri, args.op))
            invoke.resolve(JSObject().apply { put("fd", fd.detachFd()) })
        } catch (_: Exception) { invoke.reject("File access failed") }
    }

    @Command
    fun lookup(invoke: Invoke) {
        val term = invoke.parseArgs(VaultArgs::class.java).key
        val intent = Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain")
            .putExtra(Intent.EXTRA_PROCESS_TEXT, term)
            .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
        val ok = runCatching { host.startActivity(intent) }.isSuccess
        invoke.resolve(JSObject().apply { put("opened", ok) })
    }

    @ActivityCallback
    fun picked(invoke: Invoke, result: ActivityResult) {
        val args = picker ?: return invoke.reject("Missing request")
        picker = null
        val intent = result.data
        val resolver = host.contentResolver
        val files = JSONArray()
        val response = JSObject()
        try {
            if (result.resultCode == Activity.RESULT_OK && intent != null) {
                val clip = intent.clipData
                val items = if (clip != null) (0 until clip.itemCount).map { clip.getItemAt(it).uri }
                    else listOfNotNull(intent.data)
                for (uri in items) {
                    require(uri.scheme == "content")
                    if (args.persist) resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    val query = if (args.folder) DocumentsContract.buildChildDocumentsUriUsingTree(
                        uri, DocumentsContract.getTreeDocumentId(uri)) else uri
                    if (args.folder) response.put("root", uri.toString())
                    val columns = arrayOf("_display_name", "document_id")
                    resolver.query(query, if (args.folder) columns else arrayOf("_display_name"),
                        null, null, null)?.use { rows ->
                        while (rows.moveToNext() && files.length() < 1000) {
                            val doc = if (args.folder) DocumentsContract.buildDocumentUriUsingTree(
                                uri, rows.getString(1)) else uri
                            files.put(JSObject().apply {
                                put("uri", doc.toString())
                                put("name", rows.getString(0))
                            })
                        }
                    }
                }
            }
            response.put("files", files)
            invoke.resolve(response)
        } catch (_: Exception) { invoke.reject("File access failed") }
    }
}
