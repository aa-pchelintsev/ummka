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
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging

internal class PushRegistration(private val activity: ComponentActivity) {
    private val request = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (allowed) enable()
    }

    fun resume() {
        // Source builds and the native HTTP fixture have no Firebase configuration.
        if (FirebaseApp.getApps(activity).isEmpty()) return
        if (Build.VERSION.SDK_INT >= 33 &&
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            val prefs = activity.getSharedPreferences("push", Context.MODE_PRIVATE)
            if (activity.intent.action == Intent.ACTION_MAIN && !prefs.getBoolean("asked", false)) {
                prefs.edit { putBoolean("asked", true) }
                request.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
            return
        }
        enable()
    }

    private fun enable() {
        if (!NotificationManagerCompat.from(activity).areNotificationsEnabled()) return
        // The SDK keeps the current installation token and refreshes it even after process death.
        val messaging = FirebaseMessaging.getInstance()
        if (!messaging.isAutoInitEnabled) messaging.isAutoInitEnabled = true
    }
}
