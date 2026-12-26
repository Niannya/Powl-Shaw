package com.powlshaw.app

import android.app.Activity
import android.app.Application
import android.content.ContextWrapper
import android.content.Intent
import android.content.ContentValues
import android.net.Uri
import android.provider.MediaStore
import android.util.Base64
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.Window
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResult
import androidx.core.view.*
import app.tauri.annotation.*
import app.tauri.plugin.*
import java.io.File
import java.lang.ref.WeakReference
import java.util.concurrent.Executors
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
class VolumeTurnArgs {
    var enabled = false
    var blocked: Boolean? = null
}

@InvokeArg
class SavePngArgs {
    lateinit var filename: String
    lateinit var base64Png: String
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
    private val mainHandler = Handler(Looper.getMainLooper())
    private var hostRef = WeakReference(host)
    private var webRef = WeakReference<WebView>(null)
    private var webViewType: Class<out WebView>? = null
    private var lastChrome: ChromeArgs? = null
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
        private val pickerExecutor = Executors.newSingleThreadExecutor()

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
        override fun onActivityPaused(activity: Activity) {}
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

    private fun detachView() {
        hostRef.get()?.window?.peekDecorView()?.viewTreeObserver
            ?.takeIf { it.isAlive }?.removeOnGlobalLayoutListener(awaitWebView)
        backCallback.remove()
        webRef.get()?.let {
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
            (activity as? ComponentActivity)?.let {
                it.onBackPressedDispatcher.addCallback(it, backCallback)
            }
            prepare(activity.window)
            val state = lastChrome
            if (state == null) {
                val dark = (activity.resources.configuration.uiMode and 0x30) == 0x20
                webView.setBackgroundColor(Color.parseColor(if (dark) "#161412" else "#f7f6f3"))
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
    }

    override fun onWebViewHistoryChanged(webView: WebView) {
        webView.post { bindView(webView) }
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

    @Command
    fun savePng(invoke: Invoke) {
        val args = invoke.parseArgs(SavePngArgs::class.java)
        val bytes = try {
            require(args.filename.matches(Regex("""[\p{L}\p{N} _().-]{1,72}\.png""")) &&
                !args.filename.startsWith("."))
            require(args.base64Png.length <= 22369624)
            Base64.decode(args.base64Png, Base64.NO_WRAP).also {
                require(it.size in 8..16777216 && it.copyOfRange(0, 8).contentEquals(
                    byteArrayOf(0x89.toByte(), 80, 78, 71, 13, 10, 26, 10)))
            }
        } catch (_: IllegalArgumentException) {
            return invoke.reject("Invalid PNG")
        }
        if (Build.VERSION.SDK_INT >= 29) {
            Thread {
                val resolver = appContext.contentResolver
                var pending: Uri? = null
                try {
                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, args.filename)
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
                putExtra(Intent.EXTRA_TITLE, args.filename)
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
            require(url.matches(Regex("https://[^\\s\\u0000-\\u001f\\\"'<>]+")))
            require(url.startsWith("https://powlshaw.com/") || url.startsWith("https://github.com/Tzimtzum414/PowlShaw/"))
            mainHandler.post {
                try {
                    checkNotNull(activeHost()).startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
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

    @ActivityCallback
    fun picked(invoke: Invoke, result: ActivityResult) {
        val args = picker ?: return invoke.reject("Missing request")
        picker = null
        val intent = result.data
        if (result.resultCode != Activity.RESULT_OK || intent == null) {
            return invoke.resolve(JSObject().apply { put("files", JSONArray()) })
        }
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
                invoke.resolve(selection.first)
                if (selection.second && activeHost() != null) {
                    Toast.makeText(appContext, "文件超过 $FILE_LIMIT 个，本次只读取前 $FILE_LIMIT 个。",
                        Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun readSelection(intent: Intent, args: PickArgs, signal: CancellationSignal): Pair<JSObject, Boolean> {
        val resolver = appContext.contentResolver
        val files = JSONArray()
        val response = JSObject()
        val clip = intent.clipData
        val items = if (clip != null) (0 until clip.itemCount).asSequence().mapNotNull { clip.getItemAt(it).uri }
            else listOfNotNull(intent.data).asSequence()
        val columns = if (args.folder) arrayOf("_display_name", "document_id") else arrayOf("_display_name")
        var truncated = false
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
                val query = if (args.folder) DocumentsContract.buildChildDocumentsUriUsingTree(
                    uri, DocumentsContract.getTreeDocumentId(uri)) else uri
                if (args.folder) response.put("root", uri.toString())
                resolver.query(query, columns, null, null, null, signal)?.use { rows ->
                    while (!signal.isCanceled && rows.moveToNext()) {
                        signal.throwIfCanceled()
                        if (files.length() >= FILE_LIMIT) {
                            truncated = true
                            break
                        }
                        try {
                            val doc = if (args.folder) DocumentsContract.buildDocumentUriUsingTree(
                                uri, rows.getString(1)) else uri
                            val name = rows.getString(0).orEmpty().substringAfterLast('/')
                                .substringAfterLast('\\').trim().ifBlank { "book" }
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
                        } catch (_: Exception) {
                            // A broken child must not cancel the remaining files.
                        }
                    }
                }
            } catch (_: Exception) {
                signal.throwIfCanceled()
                // Providers may reject one URI. Continue with the other selections.
            }
            if (truncated) break
        }
        response.put("files", files)
        return response to truncated
    }
}
