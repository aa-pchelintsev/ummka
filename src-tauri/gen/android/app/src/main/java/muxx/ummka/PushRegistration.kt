package muxx.ummka

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.edit
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging

// MainActivity is singleTask. Match Mattermost Mobile’s resume/pause boundary without process lifecycle delay.
internal object PushVisibility : DefaultLifecycleObserver {
    @Volatile
    var visible = false
        private set

    override fun onResume(owner: LifecycleOwner) { visible = true }
    override fun onPause(owner: LifecycleOwner) { visible = false }
}

internal class PushRegistration(private val activity: ComponentActivity) {
    private val request = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (allowed) enable() else PushAccounts.schedule(activity)
    }

    private var launcherEntry = false

    // Capture the original intent before browser-only links are routed or rewritten.
    fun enter(intent: Intent?) {
        launcherEntry = intent?.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_LAUNCHER)
    }

    fun resume() {
        val mayAsk = launcherEntry
        launcherEntry = false
        // Source builds and the native HTTP fixture have no Firebase configuration.
        if (FirebaseApp.getApps(activity).isEmpty()) return
        if (Build.VERSION.SDK_INT >= 33 &&
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            val prefs = activity.getSharedPreferences("push", Context.MODE_PRIVATE)
            if (mayAsk && !prefs.getBoolean("asked", false)) {
                prefs.edit { putBoolean("asked", true) }
                request.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
            PushAccounts.schedule(activity, force = false)
            return
        }
        enable()
    }

    private fun enable() {
        PushAccounts.schedule(activity, force = false)
        if (!NotificationManagerCompat.from(activity).areNotificationsEnabled()) return
        // The SDK keeps the current installation token and refreshes it even after process death.
        val messaging = FirebaseMessaging.getInstance()
        if (!messaging.isAutoInitEnabled) messaging.isAutoInitEnabled = true
    }
}
