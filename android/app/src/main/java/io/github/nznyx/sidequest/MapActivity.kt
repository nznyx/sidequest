package io.github.nznyx.sidequest

import android.content.*
import android.net.Uri
import android.os.Bundle
import androidx.activity.result.contract.ActivityResultContracts
import android.webkit.*
import androidx.activity.*
import androidx.activity.compose.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView

class MapActivity : ComponentActivity() {
    companion object {
        fun open(context: Context, mission: Long = 0) {
            context.startActivity(Intent(context, MapActivity::class.java).putExtra(MissionWidget.OPEN, mission))
        }
    }

    private lateinit var map: WebView
    private var chooser: ValueCallback<Array<Uri>>? = null
    private val pickFile = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        chooser?.onReceiveValue(uri?.let { arrayOf(it) })
        chooser = null
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(android.graphics.Color.TRANSPARENT))
        val origin = serverOrigin(Api.server(this), BuildConfig.DEBUG)
        val id = intent.getLongExtra(MissionWidget.OPEN, 0)
        map = WebView(this).apply {
            layoutParams = android.view.ViewGroup.LayoutParams(-1, -1)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>,
                                               params: FileChooserParams): Boolean {
                    chooser?.onReceiveValue(null)
                    chooser = callback
                    val types = params.acceptTypes.filter { '/' in it }.ifEmpty { listOf("*/*") }
                    pickFile.launch(types.toTypedArray())
                    return true
                }
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val url = request.url
                    if (url.toString().startsWith("$origin/")) return false
                    if (request.isForMainFrame && url.scheme == "https")
                        runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
                    return true
                }
            }
            loadUrl(origin + if (id > 0) "/?mission=$id" else "/")
        }
        setContent {
            MaterialTheme(colorScheme = darkColorScheme(surface = ink)) {
                Surface {
                    Column(Modifier.safeDrawingPadding()) {
                        Header("Карта", { finish() })
                        AndroidView(factory = { map }, modifier = Modifier.fillMaxSize())
                    }
                }
            }
        }
    }
    override fun onDestroy() {
        chooser?.onReceiveValue(null)
        map.destroy()
        super.onDestroy()
    }
}
