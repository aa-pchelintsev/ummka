package muxx.ummka

import android.app.NotificationManager
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Intent
import android.os.Build
import android.content.Context
import androidx.annotation.Keep
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

@Keep
internal object PushAccounts {
    external fun sync(token: String, stopped: AtomicBoolean = AtomicBoolean()): Boolean
    external fun registered(registration: String): Boolean
    external fun open(registration: String, post: String)
    private external fun retired(registration: String): Boolean

    val worker = Executors.newSingleThreadExecutor()

    // A previous process may have committed logout or token rotation and died
    // before Android removed the preview. Never remove unrelated notifications.
    fun prune(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        for (card in manager.activeNotifications) {
            val tag = card.tag ?: continue
            val id = card.notification.extras.getString("ummka.registration") ?: continue
            if (card.id == 1 && retired(id)) manager.cancel(tag, card.id)
        }
    }

    // The first grant can arrive from Settings with no activity running.
    fun enableMessaging(): FirebaseMessaging = FirebaseMessaging.getInstance().also {
        if (!it.isAutoInitEnabled) it.isAutoInitEnabled = true
    }

    private const val JOB = 40779
    private var lastEnabled: Boolean? = null

    @Synchronized
    fun schedule(context: Context, force: Boolean = true): Boolean {
        if (FirebaseApp.getApps(context).isEmpty()) return false
        val enabled = context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
        // A completed probe may have found no plugin. Probe again on the
        // next foreground entry, coalescing only work still owned by Android.
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (!force && lastEnabled == enabled && scheduler.getPendingJob(JOB) != null) return true
        val job = JobInfo.Builder(JOB, ComponentName(context, PushSyncJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPersisted(true)
            .build()
        val accepted = try {
            scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS
        } catch (_: IllegalStateException) {
            false
        }
        if (accepted) lastEnabled = enabled
        return accepted
    }
}

// Android 9+ sends this package-specific broadcast even without an activity.
// The job rechecks the current setting instead of trusting an old broadcast.
class PushBlockReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (Build.VERSION.SDK_INT >= 28 && intent.action == NotificationManager.ACTION_APP_BLOCK_STATE_CHANGED) {
            PushAccounts.schedule(context)
        }
    }
}

// Fetch the latest token when the job actually runs. Neither intents nor the scheduler store credentials.
class PushSyncJob : JobService() {
    private class Run(val params: JobParameters, val stopped: AtomicBoolean = AtomicBoolean())
    private var current: Run? = null

    override fun onStartJob(params: JobParameters): Boolean {
        current?.stopped?.set(true)
        val run = Run(params)
        current = run
        PushAccounts.worker.execute {
            if (run.stopped.get()) return@execute
            val success = runCatching {
                val manager = getSystemService(NotificationManager::class.java)
                val token = if (manager.areNotificationsEnabled()) {
                    Tasks.await(PushAccounts.enableMessaging().token, 20, TimeUnit.SECONDS).also { require(it.isNotBlank()) }
                } else ""
                !run.stopped.get() && PushAccounts.sync(token, run.stopped)
            }.getOrDefault(false)
            android.os.Handler(mainLooper).post {
                if (current === run) {
                    current = null
                    jobFinished(params, !success)
                }
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        current?.takeIf { it.params.jobId == params.jobId }?.let {
            it.stopped.set(true)
            current = null
        }
        return true
    }
}
