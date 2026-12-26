package com.powlshaw.app

import android.app.Activity
import android.app.Application
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.Window
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResult
import androidx.annotation.MainThread
import androidx.core.content.FileProvider
import androidx.core.view.*
import androidx.lifecycle.Lifecycle
import app.tauri.annotation.*
import app.tauri.plugin.*
import java.io.File
import java.lang.ref.WeakReference
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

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
class SelectionMenuArgs {
    var enabled = false
    var sequence: Long? = null
}

@InvokeArg
class VolumeTurnArgs {
    var enabled = false
    var blocked: Boolean? = null
}

@InvokeArg
class TakePendingOAuthArgs {
    var nonce: String? = null
}

@InvokeArg
class SavePngArgs {
    lateinit var filename: String
    lateinit var base64Png: String
    var bookKey: String? = null
    var scopeKey: String? = null
}

@InvokeArg
class ClearShareCacheArgs {
    var bookKey: String? = null
    var scopeKey: String? = null
}

@InvokeArg
class ChromeArgs {
    lateinit var surfaceHex: String
    var isDarkIcons = true
    var hideStatusBar = false
    var volumeTurnBlocked: Boolean? = null
    var revision = 0L
}

@InvokeArg
class PickArgs {
    var folder = false
    var multiple = true
    var persist = false
}

@InvokeArg
class BackupArgs {
    lateinit var path: String
}

@TauriPlugin
class SystemChromePlugin(host: Activity) : Plugin(host) {
    private val appContext = host.applicationContext
    private val store by lazy { LegacySecureStorageBridge(appContext) }
    private var hostRef = WeakReference(host)
    private var webRef = WeakReference<WebView>(null)
    private var webViewType: Class<out WebView>? = null
    private var lastChrome: ChromeArgs? = null
    private var selectionSequence = -1L
    @Volatile private var desiredSelection: SelectionMenuArgs? = null
    private var volumeEnabled = false
    private var volumeBlocked: Boolean? = null
    private var picker: PickArgs? = null
    private var scan: CancellationSignal? = null
    private fun activeHost() = hostRef.get()?.takeUnless { it.isDestroyed || it.isFinishing }
    private val view: WebView?
        get() = webRef.get()?.takeIf {
            it.isAttachedToWindow && it.rootView === activeHost()?.window?.decorView
        }
    private val backCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            view?.evaluateJavascript("window.dispatchEvent(new CustomEvent('ps-native-back'))", null)
        }
    }

    companion object {
        private const val FILE_LIMIT = 1000
        private val mainHandler = Handler(Looper.getMainLooper())
        private val pickerExecutor = Executors.newSingleThreadExecutor()
        private val pngExecutor = Executors.newSingleThreadExecutor()
        private val pendingPngs = mutableSetOf<File>()
        // Legacy files have only the numeric createTempFile suffix. A scoped purge skips them.
        private const val TAG = "([A-Za-z0-9_-]{43}|~)"
        private val cachedPngName = Regex("""powlshaw-(?:$TAG\.$TAG\.)?-?\d+\.png""")

        // MainActivity, WebView binding and command consumption all use the main thread.
        private const val OAUTH_LIMIT = 8
        private const val OAUTH_TTL_MS = 5 * 60_000L
        private val oauthNonce = Regex("[A-Za-z0-9_-]{16,128}")
        private class PendingOAuth(val url: String, val expiresAt: Long)
        private val pendingOAuth = linkedMapOf<String, PendingOAuth>()
        private val expireOAuth = Runnable { prunePendingOAuth() }

        // Keep one timer for the oldest entry. Recheck elapsed time on access after device sleep.
        private fun prunePendingOAuth() {
            val now = SystemClock.elapsedRealtime()
            pendingOAuth.values.removeAll { it.expiresAt <= now }
            mainHandler.removeCallbacks(expireOAuth)
            val next = pendingOAuth.values.firstOrNull() ?: return
            mainHandler.postDelayed(expireOAuth, next.expiresAt - now)
        }

        @MainThread
        fun captureOAuth(intent: Intent?) {
            val uri = intent?.data ?: return
            if (intent.action != Intent.ACTION_VIEW || uri.scheme != "com.powlshaw.app" ||
                uri.host != "oauth" || uri.encodedAuthority != "oauth" ||
                uri.encodedPath != "/gdrive" || !uri.fragment.isNullOrEmpty()) return

            // Match Rust's form decoding. Split before decoding so escaped separators stay in the value.
            val fields = uri.encodedQuery?.split('&', limit = 3) ?: return
            if (fields.size != 2) return
            val params = try {
                fields.associate {
                    URLDecoder.decode(it.substringBefore('='), "UTF-8") to
                        URLDecoder.decode(it.substringAfter('=', ""), "UTF-8")
                }
            } catch (_: IllegalArgumentException) {
                return
            }
            val nonce = params["nonce"] ?: return
            if (!oauthNonce.matches(nonce)) return
            val result = params["code"] ?: params["error"] ?: return
            if (result.isEmpty() || result.toByteArray().size > 2048 ||
                result.any { it.isWhitespace() || it.isISOControl() || it == '\uFFFD' }) return

            // Reinsert retries at the newest position without displacing a different attempt.
            pendingOAuth.remove(nonce)
            // Rust requires an absent fragment. Preserve the encoded query verbatim.
            val url = uri.toString().removeSuffix("#")
            pendingOAuth[nonce] = PendingOAuth(url, SystemClock.elapsedRealtime() + OAUTH_TTL_MS)
            if (pendingOAuth.size > OAUTH_LIMIT) pendingOAuth.remove(pendingOAuth.keys.first())
            prunePendingOAuth()
        }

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

    // Tauri may keep an already-loaded plugin across a singleTask host recreation.
    // The application observer must not keep the plugin or the old window alive.
    private class HostLifecycle(plugin: SystemChromePlugin) : Application.ActivityLifecycleCallbacks {
        private val owner = WeakReference(plugin)

        override fun onActivityResumed(activity: Activity) {
            if (activity !is MainActivity) return
            val plugin = owner.get()
                ?: return activity.application.unregisterActivityLifecycleCallbacks(this)
            plugin.trackHost(activity)
            val decor = activity.window.decorView
            decor.post {
                if (plugin.activeHost() !== activity || plugin.view != null || plugin.webViewType == null) {
                    return@post
                }
                // Wry may insert the replacement WebView after the first resume.
                val observer = decor.viewTreeObserver
                observer.removeOnGlobalLayoutListener(plugin.awaitWebView)
                observer.addOnGlobalLayoutListener(plugin.awaitWebView)
                plugin.awaitWebView.onGlobalLayout()
            }
        }

        override fun onActivityDestroyed(activity: Activity) {
            val plugin = owner.get()
            if (plugin == null) {
                activity.application.unregisterActivityLifecycleCallbacks(this)
            } else if (plugin.hostRef.get() === activity) {
                plugin.detachView()
                plugin.hostRef.clear()
                plugin.scan?.cancel()
                plugin.scan = null
                if (activity.isFinishing) activity.application.unregisterActivityLifecycleCallbacks(this)
            }
        }

        override fun onActivityCreated(activity: Activity, state: Bundle?) {
            if (activity is MainActivity) owner.get()?.trackHost(activity)
        }
        override fun onActivityStarted(activity: Activity) {}
        override fun onActivityPaused(activity: Activity) {
            owner.get()?.takeIf { it.hostRef.get() === activity }?.resetSelection()
        }
        override fun onActivityStopped(activity: Activity) {}
        override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
    }

    init {
        host.application.registerActivityLifecycleCallbacks(HostLifecycle(this))
    }

    private val awaitWebView = object : ViewTreeObserver.OnGlobalLayoutListener {
        override fun onGlobalLayout() {
            val decor = activeHost()?.window?.decorView ?: return
            val webView = findReaderView(decor) ?: return
            if (!webView.isAttachedToWindow) return
            decor.viewTreeObserver.removeOnGlobalLayoutListener(this)
            bindView(webView)
        }
    }

    // Only recover the same kind of WebView previously supplied by Tauri.
    private fun findReaderView(root: View): WebView? {
        if (root is WebView) return root.takeIf { it.javaClass == webViewType }
        if (root is ViewGroup) {
            for (index in 0 until root.childCount) {
                findReaderView(root.getChildAt(index))?.let { return it }
            }
        }
        return null
    }

    @Synchronized
    private fun resetSelection() {
        desiredSelection = null
        (hostRef.get() as? MainActivity)?.setSelectionMenuSuppressed(null)
    }

    private val selectionLifecycle = object : View.OnAttachStateChangeListener {
        override fun onViewAttachedToWindow(v: View) {}
        override fun onViewDetachedFromWindow(v: View) {
            if (webRef.get() === v) resetSelection()
        }
    }

    private fun detachView() {
        resetSelection()
        hostRef.get()?.window?.peekDecorView()?.viewTreeObserver
            ?.takeIf { it.isAlive }?.removeOnGlobalLayoutListener(awaitWebView)
        backCallback.remove()
        webRef.get()?.let {
            it.removeOnAttachStateChangeListener(selectionLifecycle)
            ViewCompat.setOnApplyWindowInsetsListener(it, null)
            ViewCompat.setWindowInsetsAnimationCallback(it, null)
        }
        webRef.clear()
    }

    private fun trackHost(activity: Activity) {
        if (hostRef.get() === activity) return
        detachView()
        hostRef = WeakReference(activity)
    }

    override fun load(webView: WebView) {
        webView.post {
            if (!webView.isAttachedToWindow) return@post
            if (activeHost() == null) {
                val activity = generateSequence(webView.context) { (it as? ContextWrapper)?.baseContext }
                    .filterIsInstance<MainActivity>().firstOrNull() ?: return@post
                if (activity.isDestroyed || activity.isFinishing ||
                    activity.window.decorView !== webView.rootView) return@post
                trackHost(activity)
            }
            bindView(webView)
        }
    }

    private fun bindView(webView: WebView) {
        val activity = activeHost() ?: return
        if (!webView.isAttachedToWindow || webView.rootView !== activity.window.decorView) return
        if (view !== webView) {
            detachView()
            webViewType = webView.javaClass
            webRef = WeakReference(webView)
            webView.addOnAttachStateChangeListener(selectionLifecycle)
            (activity as? ComponentActivity)?.let {
                it.onBackPressedDispatcher.addCallback(it, backCallback)
            }
            prepare(activity.window)
            val state = lastChrome
            if (state == null) {
                val dark = (activity.resources.configuration.uiMode and 0x30) == 0x20
                webView.setBackgroundColor(Color.parseColor(if (dark) "#121315" else "#f7f6f3"))
            } else {
                applyChrome(activity, state, rebind = true)
            }
            (activity as? MainActivity)?.setVolumeTurn(webView, volumeEnabled, volumeBlocked)
            ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
                if (view === webView) publish(insets)
                insets
            }
            ViewCompat.setWindowInsetsAnimationCallback(webView, object :
                WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                override fun onProgress(insets: WindowInsetsCompat,
                    runningAnimations: MutableList<WindowInsetsAnimationCompat>): WindowInsetsCompat {
                    if (view === webView) publish(insets)
                    return insets
                }
            })
        }
        ViewCompat.requestApplyInsets(webView)
        dispatchPendingOAuth()
    }

    override fun onWebViewHistoryChanged(webView: WebView) {
        webView.post { bindView(webView) }
    }

    override fun onNewIntent(intent: Intent) {
        // MainActivity has already staged the URL. A later bind handles an absent WebView.
        val url = intent.dataString?.removeSuffix("#") ?: return
        if (pendingOAuth.values.any { it.url == url }) dispatchPendingOAuth()
    }

    private fun dispatchPendingOAuth() {
        if (pendingOAuth.isEmpty()) return
        prunePendingOAuth()
        // Posting JS is not acknowledgement. Navigation can discard it before the listener
        // runs, so retry on the next shell bind until takePendingOAuth consumes the nonce.
        if (pendingOAuth.isEmpty()) return
        val web = view ?: return
        val page = web.url ?: return
        // Only deliver the code to the app shell. Check again when the script runs.
        val origin = when {
            page.startsWith("http://tauri.localhost/") -> "http://tauri.localhost"
            page.startsWith("https://tauri.localhost/") -> "https://tauri.localhost"
            page.startsWith("http://127.0.0.1:1420/") &&
                (appContext.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0 -> "http://127.0.0.1:1420"
            else -> return
        }
        for (callback in pendingOAuth.values) {
            web.evaluateJavascript(
                "if (location.origin === '$origin') {" +
                    "window.dispatchEvent(new CustomEvent('ps-oauth-callback', { detail: { url: ${JSONObject.quote(callback.url)} } }));" +
                    "}", null
            )
        }
    }

    @Command
    fun takePendingOAuth(invoke: Invoke) {
        val nonce = invoke.parseArgs(TakePendingOAuthArgs::class.java).nonce
        mainHandler.post {
            prunePendingOAuth()
            val key = nonce ?: pendingOAuth.keys.lastOrNull()
            val url = key?.let { pendingOAuth.remove(it)?.url }
            invoke.resolve(JSObject().apply { put("url", url ?: JSONObject.NULL) })
        }
    }

    private fun publish(i: WindowInsetsCompat) {
        val web = view ?: return
        val bars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        val stable = i.getInsetsIgnoringVisibility(bars)
        val live = i.getInsets(bars)
        val gestures = i.getInsets(WindowInsetsCompat.Type.systemGestures())
        val ime = i.getInsets(WindowInsetsCompat.Type.ime())
        val top = if (lastChrome?.hideStatusBar == true) {
            i.getInsets(WindowInsetsCompat.Type.displayCutout()).top
        } else stable.top
        val values = listOf(top,stable.right,stable.bottom,stable.left,
            live.top,live.right,live.bottom,live.left,ime.bottom,gestures.left,gestures.right)
        val names = "native-safe-top native-safe-right native-safe-bottom native-safe-left " +
            "live-top live-right live-bottom live-left ime-bottom gesture-left gesture-right"
        web.evaluateJavascript("(()=>{const s=document.documentElement?.style;if(!s)return;" +
            "'$names'.split(' ').forEach((n,i)=>s.setProperty('--ps-'+n," +
            "$values[i]/window.devicePixelRatio+'px'))})()", null)
    }

    @Command
    @Synchronized
    fun selectionMenu(invoke: Invoke) {
        val args = invoke.parseArgs(SelectionMenuArgs::class.java)
        args.sequence?.let {
            if (it <= selectionSequence) return invoke.resolve()
            selectionSequence = it
        }
        // Identity also orders legacy callers that only send enabled.
        desiredSelection = args
        mainHandler.post {
            if (desiredSelection !== args) return@post invoke.resolve()
            val activity = activeHost() as? MainActivity ?: return@post invoke.reject("Activity unavailable")
            val reader = view
            if (args.enabled && (reader == null || !activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))) {
                return@post invoke.reject("Reader unavailable")
            }
            activity.setSelectionMenuSuppressed(if (args.enabled) reader else null)
            invoke.resolve()
        }
    }

    @Command
    fun volumeTurn(invoke: Invoke) {
        val args = invoke.parseArgs(VolumeTurnArgs::class.java)
        mainHandler.post {
            val activity = activeHost() as? MainActivity ?: return@post invoke.reject("Activity unavailable")
            volumeEnabled = args.enabled
            args.blocked?.let { volumeBlocked = it }
            activity.setVolumeTurn(view, args.enabled, args.blocked)
            invoke.resolve()
        }
    }

    private var pendingPng: ByteArray? = null

    private data class PngData(val filename: String, val bytes: ByteArray, val prefix: String)

    private fun shareTag(key: String?): String? = key?.let {
        require(it.isNotBlank())
        val digest = MessageDigest.getInstance("SHA-256").digest(it.toByteArray(Charsets.UTF_8))
        Base64.encodeToString(digest, Base64.NO_WRAP or Base64.NO_PADDING or Base64.URL_SAFE)
    }

    private fun readPng(invoke: Invoke): PngData? = try {
        val args = invoke.parseArgs(SavePngArgs::class.java)
        require(args.filename.matches(Regex("""[\p{L}\p{N} _().-]{1,72}\.png""")) &&
            !args.filename.startsWith("."))
        require(args.base64Png.length <= 22369624)
        val bytes = Base64.decode(args.base64Png, Base64.NO_WRAP)
        require(bytes.size in 8..16777216 && bytes.copyOfRange(0, 8).contentEquals(
            byteArrayOf(0x89.toByte(), 80, 78, 71, 13, 10, 26, 10)))
        val book = shareTag(args.bookKey) ?: "~"
        val scope = shareTag(args.scopeKey) ?: "~"
        PngData(args.filename, bytes, "powlshaw-$book.$scope.")
    } catch (_: Exception) {
        invoke.reject("Invalid PNG")
        null
    }

    private val shareDirectory: File
        get() {
            val directory = File(appContext.cacheDir.canonicalFile, "share")
            check(directory.canonicalFile == directory)
            return directory
        }
    private val shareAuthority get() = "${appContext.packageName}.fileprovider"

    // Run on pngExecutor, including expiry. Never traverse subdirectories or MediaStore.
    private fun pruneSharePngs(book: String?, scope: String?, before: Long? = null): Boolean {
        val directory = shareDirectory
        if (!directory.exists()) return true
        var success = true
        for (file in checkNotNull(directory.listFiles())) {
            val tags = cachedPngName.matchEntire(file.name)?.groupValues ?: continue
            if (book != null && tags[1] != book || scope != null && tags[2] != scope) continue
            if (before != null && file.lastModified() >= before) continue
            // FileProvider canonicalizes paths. Never revoke a different book via a link.
            if (!file.isFile || file.canonicalFile != file) continue
            // Cancel a queued delivery, or wait until the grant has actually been made.
            synchronized(pendingPngs) { pendingPngs.remove(file) }
            try {
                // Revocation matches the provider path, including display-name query variants.
                val uri = FileProvider.getUriForFile(appContext, shareAuthority, file)
                appContext.revokeUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } catch (_: Exception) {
                success = false
            }
            if (!file.delete() && file.exists()) success = false
        }
        return success
    }

    @Command
    fun clearShareCache(invoke: Invoke) {
        val args = invoke.parseArgs(ClearShareCacheArgs::class.java)
        pngExecutor.execute {
            val cleared = try {
                pruneSharePngs(shareTag(args.bookKey), shareTag(args.scopeKey))
            } catch (_: Exception) {
                false
            }
            if (cleared) invoke.resolve(JSObject().apply { put("cleared", true) })
            else invoke.reject("Share cache cleanup failed")
        }
    }

    private fun cachePng(png: PngData): Pair<File, Uri> {
        val directory = shareDirectory
        check(directory.isDirectory || directory.mkdirs())
        if (!pruneSharePngs(null, null, System.currentTimeMillis() - 3_600_000L)) {
            Log.w("SystemChrome", "Could not clear expired shared PNGs")
        }
        // Never reuse a granted path, even after expiry. Keep the requested display name.
        val file = File.createTempFile(png.prefix, ".png", directory)
        try {
            file.writeBytes(png.bytes)
            return file to FileProvider.getUriForFile(appContext, shareAuthority, file, png.filename)
        } catch (error: Exception) {
            if (!file.delete()) Log.w("SystemChrome", "Could not remove an incomplete shared PNG")
            throw error
        }
    }

    private fun withCachedPng(invoke: Invoke, deliver: (Activity, Uri) -> Unit) {
        pngExecutor.execute {
            val png = readPng(invoke) ?: return@execute
            val (file, uri) = try {
                cachePng(png)
            } catch (_: Exception) {
                return@execute invoke.reject("PNG export failed")
            }
            synchronized(pendingPngs) { pendingPngs.add(file) }
            mainHandler.post {
                synchronized(pendingPngs) {
                    if (!pendingPngs.remove(file)) return@post invoke.reject("PNG expired")
                    val activity = activeHost() ?: return@post invoke.reject("Activity unavailable")
                    try {
                        deliver(activity, uri)
                    } catch (_: Exception) {
                        invoke.reject("PNG delivery failed")
                    }
                }
            }
        }
    }

    @Command
    fun sharePng(invoke: Invoke) {
        withCachedPng(invoke) { activity, uri ->
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "image/png"
                putExtra(Intent.EXTRA_STREAM, uri)
                clipData = ClipData.newRawUri("PowlShaw", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivity(Intent.createChooser(send, "分享书摘图"))
            // ACTION_SEND does not report whether the recipient completed the share.
            invoke.resolve(JSObject().apply {
                put("status", "opened")
                put("opened", true)
                put("shared", false)
            })
        }
    }

    @Command
    fun copyPng(invoke: Invoke) {
        withCachedPng(invoke) { _, uri ->
            val clipboard = checkNotNull(appContext.getSystemService(ClipboardManager::class.java))
            clipboard.setPrimaryClip(ClipData.newUri(appContext.contentResolver, "PowlShaw", uri))
            invoke.resolve(JSObject().apply { put("copied", true) })
        }
    }

    @Command
    fun savePng(invoke: Invoke) {
        val (filename, bytes) = readPng(invoke) ?: return
        if (Build.VERSION.SDK_INT >= 29) {
            Thread {
                val resolver = appContext.contentResolver
                var pending: Uri? = null
                try {
                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, filename)
                        put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                        put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/PowlShaw")
                        put(MediaStore.Images.Media.IS_PENDING, 1)
                    }
                    val uri = checkNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values))
                    pending = uri
                    checkNotNull(resolver.openOutputStream(uri, "w")).use { it.write(bytes) }
                    values.clear()
                    values.put(MediaStore.Images.Media.IS_PENDING, 0)
                    check(resolver.update(uri, values, null, null) == 1)
                    savedPng(invoke, uri)
                } catch (_: Exception) {
                    pending?.let { runCatching { resolver.delete(it, null, null) } }
                    invoke.reject("PNG export failed")
                }
            }.start()
        } else {
            if (pendingPng != null) return invoke.reject("Export in progress")
            pendingPng = bytes
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "image/png"
                putExtra(Intent.EXTRA_TITLE, filename)
            }
            try {
                startActivityForResult(invoke, intent, "pngDocument")
            } catch (_: Exception) {
                pendingPng = null
                invoke.reject("Document picker unavailable")
            }
        }
    }

    private fun savedPng(invoke: Invoke, uri: Uri) {
        invoke.resolve(JSObject().apply {
            put("saved", true)
            put("path", uri.toString())
        })
    }

    @ActivityCallback
    fun pngDocument(invoke: Invoke, result: ActivityResult) {
        val bytes = pendingPng
        pendingPng = null
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            invoke.resolve(JSObject().apply { put("saved", false) })
            return
        }
        if (uri.scheme != "content" || bytes == null) return invoke.reject("Invalid document")
        Thread {
            try {
                checkNotNull(appContext.contentResolver.openOutputStream(uri, "wt")).use { it.write(bytes) }
                savedPng(invoke, uri)
            } catch (_: Exception) {
                invoke.reject("PNG export failed")
            }
        }.start()
    }

    @Command
    fun backIntercept(invoke: Invoke) {
        val args = invoke.parseArgs(BackInterceptArgs::class.java)
        mainHandler.post {
            if (activeHost() == null) return@post invoke.reject("Activity unavailable")
            backCallback.isEnabled = args.enabled
            invoke.resolve()
        }
    }

    private fun applyChrome(activity: Activity, args: ChromeArgs, rebind: Boolean = false) {
        val color = Color.parseColor(args.surfaceHex)
        val window = activity.window
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        window.setBackgroundDrawable(ColorDrawable(color))
        view?.setBackgroundColor(color)
        controller.isAppearanceLightStatusBars = args.isDarkIcons
        controller.isAppearanceLightNavigationBars = args.isDarkIcons
        if (rebind || lastChrome?.hideStatusBar != args.hideStatusBar) {
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            if (args.hideStatusBar) controller.hide(WindowInsetsCompat.Type.statusBars())
            else controller.show(WindowInsetsCompat.Type.statusBars())
        }
    }

    @Command
    fun chrome(invoke: Invoke) {
        val args = invoke.parseArgs(ChromeArgs::class.java)
        mainHandler.post {
            val activity = activeHost() ?: return@post invoke.reject("Activity unavailable")
            try {
                if (args.revision >= (lastChrome?.revision ?: -1L)) {
                    applyChrome(activity, args)
                    lastChrome = args
                    // chrome_apply already forwards state. Reader overlays can
                    // suspend interception independently of the user's setting.
                    args.volumeTurnBlocked?.let {
                        volumeBlocked = it
                        (activity as? MainActivity)?.setVolumeTurn(view, blocked = it)
                    }
                    view?.let { ViewCompat.getRootWindowInsets(it)?.let(::publish) }
                }
                invoke.resolve()
            } catch (_: Exception) { invoke.reject("Chrome unavailable") }
        }
    }

    @Command
    fun root(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("path", appContext.noBackupFilesDir.canonicalPath) })
    }

    @Command
    fun vault(invoke: Invoke) {
        try {
            val value = store.access(invoke.parseArgs(VaultArgs::class.java))
            invoke.resolve(JSObject().apply { put("value", value) })
        } catch (_: Exception) {
            invoke.reject("Vault unavailable. Please retry.")
        }
    }

    @Command
    fun exportBackup(invoke: Invoke) {
        try {
            val stage = File(invoke.parseArgs(BackupArgs::class.java).path).canonicalFile
            val dir = requireNotNull(stage.parentFile)
            require(dir.parentFile == appContext.noBackupFilesDir.canonicalFile && dir.name.startsWith(".backup-"))
            require(stage.isFile && stage.extension in setOf("psv3", "md") && stage.length() >= 16)
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = if (stage.extension == "md") "text/markdown" else "application/octet-stream"
                putExtra(Intent.EXTRA_TITLE, stage.name)
            }
            startActivityForResult(invoke, intent, "backupDocument")
        } catch (_: Exception) {
            invoke.reject("Backup export unavailable")
        }
    }

    @ActivityCallback
    fun backupDocument(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null || uri.scheme != "content") {
            return invoke.reject("Backup export cancelled")
        }
        val stage = File(invoke.parseArgs(BackupArgs::class.java).path)
        Thread {
            val resolver = appContext.contentResolver
            var created = false
            try {
                // Only the create-document result is eligible. Never request a
                // truncating descriptor, even if a provider returns an old URI.
                checkNotNull(resolver.openFileDescriptor(uri, "rw")).use { fd ->
                    check(fd.statSize == 0L)
                    created = true
                    ParcelFileDescriptor.AutoCloseOutputStream(fd).use { out ->
                        val size = stage.length()
                        check(size >= 16 && stage.inputStream().use { it.copyTo(out) } == size)
                        out.flush()
                        out.fd.sync()
                        check(fd.statSize == size)
                    }
                }
            } catch (_: Exception) {
                if (created) runCatching { DocumentsContract.deleteDocument(resolver, uri) }
                return@Thread invoke.reject("Backup export failed")
            }
            invoke.resolve()
        }.start()
    }

    @Command
    fun pick(invoke: Invoke) {
        val args = invoke.parseArgs(PickArgs::class.java)
        val intent = if (args.folder) Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            else Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, args.multiple)
            }
        mainHandler.post {
            if (activeHost() == null) return@post invoke.reject("Activity unavailable")
            if (picker != null || scan != null) return@post invoke.reject("Picker in progress")
            picker = args
            try {
                startActivityForResult(invoke, intent, "picked")
            } catch (_: Exception) {
                picker = null
                invoke.reject("Document picker unavailable")
            }
        }
    }

    @Command
    fun descriptor(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(VaultArgs::class.java)
            val uri = android.net.Uri.parse(args.key)
            require(uri.scheme == "content" && args.op == "r")
            val fd = requireNotNull(appContext.contentResolver.openFileDescriptor(uri, "r"))
            invoke.resolve(JSObject().apply { put("fd", fd.detachFd()) })
        } catch (_: Exception) { invoke.reject("File access failed") }
    }

    @Command
    fun lookup(invoke: Invoke) {
        val term = invoke.parseArgs(VaultArgs::class.java).key
        val intent = Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain")
            .putExtra(Intent.EXTRA_PROCESS_TEXT, term)
            .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
        mainHandler.post {
            val ok = runCatching { checkNotNull(activeHost()).startActivity(intent) }.isSuccess
            invoke.resolve(JSObject().apply { put("opened", ok) })
        }
    }

    @Command
    fun openUrl(invoke: Invoke) {
        try {
            val url = invoke.parseArgs(VaultArgs::class.java).key
            require(url.none { it.isWhitespace() || it.isISOControl() || it in "\"'<>" })
            require(url.startsWith("https://powlshaw.com/") ||
                url.startsWith("https://github.com/Tzimtzum414/PowlShaw/") ||
                url.startsWith("https://accounts.google.com/o/oauth2/"))
            val uri = Uri.parse(url)
            // Keep browser path normalization inside the allowed prefix, including encoded dots.
            val path = requireNotNull(uri.path)
            require('\\' !in path && path.split('/').none { it == ".." })
            mainHandler.post {
                try {
                    checkNotNull(activeHost()).startActivity(Intent(Intent.ACTION_VIEW, uri))
                    invoke.resolve()
                } catch (_: Exception) {
                    invoke.reject("链接地址不受支持")
                }
            }
        } catch (_: Exception) {
            invoke.reject("链接地址不受支持")
        }
    }

    private fun extensionForMime(mime: String?): String? = when (mime?.substringBefore(';')?.trim()?.lowercase()) {
        "application/epub+zip" -> ".epub"
        "text/plain" -> ".txt"
        "text/markdown" -> ".md"
        "application/vnd.comicbook+zip" -> ".cbz"
        // Generic ZIP can also be EPUB or CBZ. Leave classification to the importer.
        "application/zip", "application/x-zip-compressed" -> null
        "application/x-mobipocket-ebook" -> ".mobi"
        "application/vnd.amazon.ebook" -> ".azw3"
        else -> null
    }

    private data class Selection(val response: JSObject, val truncated: Boolean, val skipped: Int)

    @ActivityCallback
    fun picked(invoke: Invoke, result: ActivityResult) {
        val args = picker ?: return invoke.reject("Missing request")
        picker = null
        if (result.resultCode != Activity.RESULT_OK) {
            return invoke.resolve(JSObject().apply { put("files", JSONArray()) })
        }
        val intent = result.data ?: return invoke.reject("Missing file selection")
        val signal = CancellationSignal()
        scan = signal
        // Destruction and completion both settle the invocation on the main thread.
        signal.setOnCancelListener { invoke.reject("File selection cancelled") }
        pickerExecutor.execute {
            val selection = try {
                readSelection(intent, args, signal)
            } catch (_: Exception) {
                null
            }
            mainHandler.post {
                if (scan !== signal) return@post
                scan = null
                if (selection == null) return@post invoke.reject("File access failed")
                invoke.resolve(selection.response)
                if ((selection.truncated || selection.skipped > 0) && activeHost() != null) {
                    val notice = buildString {
                        if (selection.truncated) append("文件超过 $FILE_LIMIT 个，本次只读取前 $FILE_LIMIT 个。")
                        if (selection.skipped > 0) append("有 ${selection.skipped} 项无法读取，已跳过。")
                    }
                    Toast.makeText(appContext, notice, Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun readSelection(intent: Intent, args: PickArgs, signal: CancellationSignal): Selection {
        val resolver = appContext.contentResolver
        val files = JSONArray()
        val response = JSObject()
        val controls = Regex("""\p{Cc}""")
        fun addFile(doc: Uri, displayName: String?, persisted: Boolean) {
            signal.throwIfCanceled()
            val name = (displayName?.takeIf { it.isNotBlank() } ?: doc.lastPathSegment.orEmpty())
                .substringAfterLast('/').substringAfterLast('\\')
                .replace(':', '_').replace(controls, "_").trim().ifBlank { "book" }
            val withExtension = if (name.substringAfterLast('.', "").isNotBlank()) {
                name
            } else {
                val mime = runCatching { resolver.getType(doc) }.getOrNull()
                name + (extensionForMime(mime) ?: ".bin")
            }
            files.put(JSObject().apply {
                put("uri", doc.toString())
                put("name", withExtension)
                put("persisted", persisted)
            })
        }

        val items = intent.clipData?.let { clip ->
            (0 until clip.itemCount).asSequence().mapNotNull { clip.getItemAt(it).uri }
        }.orEmpty().ifEmpty { sequenceOf(requireNotNull(intent.data)) }
        val columns = if (args.folder) {
            arrayOf(OpenableColumns.DISPLAY_NAME, DocumentsContract.Document.COLUMN_DOCUMENT_ID)
        } else arrayOf(OpenableColumns.DISPLAY_NAME)
        var truncated = false
        var skipped = 0
        for (uri in items) {
            signal.throwIfCanceled()
            if (files.length() >= FILE_LIMIT) {
                truncated = true
                break
            }
            try {
                require(uri.scheme == "content")
                val persisted = if (args.persist) runCatching {
                    resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    true
                }.getOrDefault(false) else false
                if (!args.folder) {
                    // Some providers offer a readable URI but no metadata cursor or row.
                    val name = try {
                        resolver.query(uri, columns, null, null, null, signal)?.use { rows ->
                            val index = rows.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                            if (index >= 0 && rows.moveToFirst()) rows.getString(index) else null
                        }
                    } catch (denied: SecurityException) {
                        throw denied
                    } catch (_: RuntimeException) {
                        // Metadata is optional. The importer still opens the selected URI for reading.
                        signal.throwIfCanceled()
                        null
                    }
                    addFile(uri, name, persisted)
                    continue
                }
                val query = DocumentsContract.buildChildDocumentsUriUsingTree(
                    uri, DocumentsContract.getTreeDocumentId(uri))
                response.put("root", uri.toString())
                checkNotNull(resolver.query(query, columns, null, null, null, signal)).use { rows ->
                    val nameIndex = rows.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val idIndex = rows.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                    while (!signal.isCanceled && rows.moveToNext()) {
                        signal.throwIfCanceled()
                        require(idIndex >= 0)
                        if (files.length() >= FILE_LIMIT) {
                            truncated = true
                            break
                        }
                        try {
                            val id = requireNotNull(rows.getString(idIndex))
                            val doc = DocumentsContract.buildDocumentUriUsingTree(uri, id)
                            addFile(doc, if (nameIndex >= 0) rows.getString(nameIndex) else null, persisted)
                        } catch (_: Exception) {
                            signal.throwIfCanceled()
                            skipped++
                        }
                    }
                }
            } catch (_: Exception) {
                signal.throwIfCanceled()
                skipped++
            }
            if (truncated) break
        }
        signal.throwIfCanceled()
        check(skipped == 0 || files.length() > 0)
        response.put("files", files)
        return Selection(response, truncated, skipped)
    }
}
