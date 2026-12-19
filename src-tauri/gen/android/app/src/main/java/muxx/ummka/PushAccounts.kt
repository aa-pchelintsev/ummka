package muxx.ummka

import android.app.NotificationManager
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import androidx.annotation.Keep
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

@Keep
internal object PushAccounts {
    external fun sync(token: String): Boolean
    external fun registered(registration: String): Boolean
    external fun open(registration: String, post: String)

    private const val JOB = 40779
    private var lastEnabled: Boolean? = null
    private var lastScheduled = 0L

    @Synchronized
    fun schedule(context: Context, force: Boolean = true) {
        if (FirebaseApp.getApps(context).isEmpty()) return
        val enabled = context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
        val now = android.os.SystemClock.elapsedRealtime()
        if (!force && lastEnabled == enabled && now - lastScheduled < TimeUnit.HOURS.toMillis(6)) return
        val job = JobInfo.Builder(JOB, ComponentName(context, PushSyncJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .build()
        if (context.getSystemService(JobScheduler::class.java).schedule(job) == JobScheduler.RESULT_SUCCESS) {
            lastEnabled = enabled
            lastScheduled = now
        }
    }
}

// Fetch the latest token when the job actually runs. Neither intents nor the scheduler store credentials.
class PushSyncJob : JobService() {
    private var current: JobParameters? = null

    override fun onStartJob(params: JobParameters): Boolean {
        current = params
        worker.execute {
            val success = runCatching {
                val manager = getSystemService(NotificationManager::class.java)
                val token = if (manager.areNotificationsEnabled()) {
                    Tasks.await(FirebaseMessaging.getInstance().token, 20, TimeUnit.SECONDS).also { require(it.isNotBlank()) }
                } else ""
                PushAccounts.sync(token)
            }.getOrDefault(false)
            android.os.Handler(mainLooper).post {
                if (current === params) {
                    current = null
                    jobFinished(params, !success)
                }
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        current = null
        return true
    }

    private companion object {
        val worker = Executors.newSingleThreadExecutor()
    }
}
