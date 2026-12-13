package muxx.ummka

import android.app.Activity
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowCompat
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@TauriPlugin
class SystemBarsPlugin(private val host: Activity) : Plugin(host) {
    override fun load(webView: WebView) {
        host.runOnUiThread {
            (host as MainActivity).publishNavigationInsets = { insets ->
                trigger("navigation-insets", navigationInsets(insets))
            }
        }
    }

    private fun navigationInsets(insets: WindowInsetsCompat): JSObject {
        // Fullscreen video can hide the bars without resizing the window when it exits.
        val navigation = insets.getInsetsIgnoringVisibility(
            WindowInsetsCompat.Type.navigationBars() or
                WindowInsetsCompat.Type.statusBars() or
                WindowInsetsCompat.Type.displayCutout()
        )
        // MainActivity has already reserved the docked keyboard's height.
        val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
        val density = host.resources.displayMetrics.density.toDouble()
        return JSObject()
            .put("top", navigation.top / density)
            .put("bottom", (navigation.bottom - keyboard.bottom).coerceAtLeast(0) / density)
            .put("left", navigation.left / density)
            .put("right", navigation.right / density)
    }

    @Command
    fun navigationInsets(invoke: Invoke) {
        host.runOnUiThread {
            val insets = ViewCompat.getRootWindowInsets(host.window.decorView)
            if (insets == null) {
                invoke.reject("Android window insets are not available")
                return@runOnUiThread
            }
            invoke.resolve(navigationInsets(insets))
        }
    }

    @Command
    fun setVideoFullscreen(invoke: Invoke) {
        val fullscreen = invoke.getArgs().getBoolean("fullscreen")
        host.runOnUiThread {
            val bars = WindowCompat.getInsetsController(host.window, host.window.decorView)
            if (fullscreen) bars.hide(WindowInsetsCompat.Type.systemBars())
            else bars.show(WindowInsetsCompat.Type.systemBars())
            invoke.resolve()
        }
    }

    @Command
    fun setDarkIcons(invoke: Invoke) {
        val dark = invoke.getArgs().getBoolean("dark")
        host.runOnUiThread {
            WindowCompat.getInsetsController(host.window, host.window.decorView)
                .isAppearanceLightStatusBars = dark
            invoke.resolve()
        }
    }
}
