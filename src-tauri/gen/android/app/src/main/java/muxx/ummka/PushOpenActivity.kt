package muxx.ummka

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import muxx.ummka.push.destination

internal fun pushOpenIntent(context: Context) =
    Intent(context, PushOpenActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

// Joining the app task brings its current screen forward. Launching the singleTask
// MainActivity directly would finish an auth tab or picker waiting above it.
class PushOpenActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        destination(intent.getStringExtra("registration"), intent.getStringExtra("post"))?.let {
            PushAccounts.open(it.registration, it.post)
        }
        if (isTaskRoot) startActivity(Intent(this, MainActivity::class.java))
        finish()
    }
}
