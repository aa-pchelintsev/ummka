package muxx.ummka

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.BackEventCompat
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.annotation.Keep
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner

class MainActivity : TauriActivity() {
  private var content: WebView? = null
  internal var publishNavigationInsets: ((WindowInsetsCompat) -> Unit)? = null
  private val push = PushRegistration(this)
  private val documents = DocumentPicker(this)
  private val saveDocument = SaveDocument(this)

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    content = webView
    focusLinkWindow(intent)
  }

  override fun onNewIntent(intent: Intent) {
    push.enter(intent)
    browserOnlyLink(intent)?.let {
      super.onNewIntent(Intent(Intent.ACTION_MAIN))
      openBrowserLink(it)
      return
    }
    super.onNewIntent(intent)
    focusLinkWindow(intent)
  }

  private fun browserOnlyLink(intent: Intent?): Uri? {
    if (intent?.action != Intent.ACTION_VIEW) return null
    return intent.data?.takeIf {
      it.scheme == "https" && it.isHierarchical && !it.host.isNullOrEmpty() && it.userInfo == null &&
        (it.encodedQuery != null || it.encodedFragment != null)
    }
  }

  private fun openBrowserLink(uri: Uri) {
    // Resolve a generic address to the browser. Deliver the original URL intact.
    val browser = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.invalid/"))
      .addCategory(Intent.CATEGORY_BROWSABLE)
    val link = Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
    link.selector = browser
    try {
      startActivity(link)
    } catch (_: ActivityNotFoundException) {
      android.util.Log.w("UmmkaAppLinks", "No browser available for an incoming URL")
    } catch (_: SecurityException) {
      android.util.Log.w("UmmkaAppLinks", "Unable to open the browser for an incoming URL")
    }
  }

  private fun focusLinkWindow(intent: Intent?) {
    if (intent?.action != Intent.ACTION_VIEW) return
    // Wry attaches its WebView after onWebViewCreate. An OS-opened link has no
    // preceding touch to give the WebView native input focus on a cold start.
    content?.let { view -> view.post { view.requestFocus() } }
  }

  @Keep
  fun presentOriginalViewer(grant: String, displayName: String, mimeType: String): Int =
    OriginalViewerProvider.show(this, grant, displayName, mimeType)

  @Keep
  fun presentBrowserSignIn(id: String, url: String, scheme: String) {
    startActivity(Intent(this, BrowserSignInActivity::class.java)
      .putExtra("request", id).putExtra("start", url).putExtra("scheme", scheme))
  }

  @Keep
  fun dismissBrowserSignIn(id: String) {
    BrowserSignInActivity.dismiss(id)
  }

  @Keep
  fun presentDocumentPicker(id: String, kind: String, path: String, limit: Int) = runOnUiThread { documents.show(id, kind, path, limit) }

  @Keep
  fun dismissDocumentPicker(id: String) = runOnUiThread { documents.dismiss(id) }

  @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
  @androidx.annotation.Keep
  fun presentSaveDocument(id: String, name: String, mime: String) = runOnUiThread { saveDocument.show(id, name, mime) }
  @androidx.annotation.Keep
  fun dismissSaveDocument(id: String) = runOnUiThread { saveDocument.dismiss(id) }

  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    if (!saveDocument.receive(requestCode, resultCode, data) && !documents.receive(requestCode, resultCode, data)) super.onActivityResult(requestCode, resultCode, data)
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    documents.save(outState)
    saveDocument.save(outState)
  }

  override fun onDestroy() {
    if (!isChangingConfigurations) {
      documents.ownerClosed()
      saveDocument.ownerClosed()
      BrowserSignInActivity.ownerClosed()
    }
    super.onDestroy()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    push.enter(intent)
    DocumentPicker.startSession(cacheDir)
    val browserLink = browserOnlyLink(intent)
    if (browserLink != null) setIntent(Intent(Intent.ACTION_MAIN))
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    lifecycle.addObserver(PushVisibility)
    WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = false
    handleKeyboardInsetsAndBack()
    documents.restore(savedInstanceState)
    saveDocument.restore(savedInstanceState)
    if (browserLink != null && savedInstanceState == null) openBrowserLink(browserLink)
  }

  override fun onResume() {
    super.onResume()
    push.resume()
  }

  private fun handleKeyboardInsetsAndBack() {
    val root = findViewById<View>(android.R.id.content)
    val ime = WindowInsetsCompat.Type.ime()
    val baseBottom = root.paddingBottom
    // Moving focus off an editor can send Back to the Activity while the IME
    // is still on screen. Insets report target visibility before it animates out.
    var registered = false
    var visible = false
    var editingAtBackStart: Boolean? = null
    var dismissed = false
    val transitions = mutableSetOf<WindowInsetsAnimationCompat>()
    lateinit var keyboard: OnBackPressedCallback
    fun updateKeyboardBack() {
      val active = editingAtBackStart != null || (!dismissed && (visible || transitions.isNotEmpty()))
      if (active == registered) return
      registered = active
      if (active) onBackPressedDispatcher.addCallback(this, keyboard)
      else keyboard.remove()
    }
    keyboard = object : OnBackPressedCallback(true) {
      override fun handleOnBackStarted(backEvent: BackEventCompat) {
        // Predictive Back keeps its first owner even if the IME finishes hiding mid-swipe.
        editingAtBackStart = currentFocus?.onCheckIsTextEditor() == true
      }

      override fun handleOnBackCancelled() {
        editingAtBackStart = null
        updateKeyboardBack()
      }

      override fun handleOnBackPressed() {
        val editing = editingAtBackStart ?: (currentFocus?.onCheckIsTextEditor() == true)
        editingAtBackStart = null
        // A separate Back can continue navigating while this dismissal animates.
        dismissed = true
        updateKeyboardBack()
        // Android gives its IME the Back in a focused editor. A separate Back
        // can reach the Activity before it receives the insets for that hide.
        if (editing) onBackPressedDispatcher.onBackPressed()
        else WindowCompat.getInsetsController(window, root).hide(ime)
      }
    }
    ViewCompat.setWindowInsetsAnimationCallback(root, object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
      override fun onPrepare(animation: WindowInsetsAnimationCompat) {
        if (animation.typeMask and ime == 0) return
        transitions.add(animation)
        updateKeyboardBack()
      }

      override fun onProgress(
        insets: WindowInsetsCompat,
        runningAnimations: List<WindowInsetsAnimationCompat>,
      ): WindowInsetsCompat = insets

      override fun onEnd(animation: WindowInsetsAnimationCompat) {
        if (transitions.remove(animation)) updateKeyboardBack()
      }
    })
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val showing = insets.isVisible(ime)
      if (showing && !visible) dismissed = false
      visible = showing
      updateKeyboardBack()
      // Reserve the area covered by the docked keyboard in the native content view.
      // Child views still receive system bars and cutouts, and never apply the IME twice.
      val bottom = baseBottom + insets.getInsets(ime).bottom
      if (view.paddingBottom != bottom) {
        view.setPadding(view.paddingLeft, view.paddingTop, view.paddingRight, bottom)
      }
      publishNavigationInsets?.invoke(insets)
      WindowInsetsCompat.Builder(insets).setInsets(ime, Insets.NONE).build()
    }
    lifecycle.addObserver(object : DefaultLifecycleObserver {
      override fun onStart(owner: LifecycleOwner) {
        ViewCompat.requestApplyInsets(root)
      }

      override fun onStop(owner: LifecycleOwner) {
        transitions.clear()
        visible = false
        editingAtBackStart = null
        dismissed = false
        updateKeyboardBack()
      }
    })
  }
}
