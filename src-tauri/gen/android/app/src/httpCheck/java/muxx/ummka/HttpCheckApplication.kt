package muxx.ummka

import android.os.Process
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.util.Log
import java.io.File
import java.net.InetAddress

class HttpCheckApplication : UmmkaApplication() {
    // No Firebase in this APK. The fixture drives sync explicitly and can
    // refuse the scheduling request through the same JNI boundary.
    @Volatile
    internal var acceptPushSync = true
    internal override fun schedulePushSync() = acceptPushSync

    override fun onCreate() {
        super.onCreate()
        val canary = File(applicationInfo.dataDir, "pdf-isolation-canary")
        if (Process.isApplicationUid(Process.myUid())) {
            canary.writeText("synthetic private file")
            check(canary.readText() == "synthetic private file")
            Log.i("UmmkaPdfFixture", "owner ${Process.myUid()} ${canary.absolutePath}")
            return
        }
        check(Process.myUid() != applicationInfo.uid)
        try {
            Os.close(Os.open(canary.absolutePath, OsConstants.O_RDONLY, 0))
            error("Isolated reader opened the fixture owner's private file")
        } catch (error: ErrnoException) {
            // Android can hide the owner's private directory in the isolated
            // process mount namespace. The host compares both absolute paths.
            check(error.errno == OsConstants.ENOENT || error.errno == OsConstants.EACCES || error.errno == OsConstants.EPERM) {
                "Unexpected private-file errno ${error.errno}"
            }
            Log.i("UmmkaPdfFixture", "isolated ${Process.myUid()} ${error.errno} ${canary.absolutePath}")
        }
        try {
            val socket = Os.socket(OsConstants.AF_INET, OsConstants.SOCK_STREAM, 0)
            try {
                Os.connect(socket, InetAddress.getByName("127.0.0.1"), 9)
            } finally {
                Os.close(socket)
            }
            error("Isolated reader opened a network connection")
        } catch (error: ErrnoException) {
            check(error.errno == OsConstants.EACCES || error.errno == OsConstants.EPERM) {
                "Unexpected network errno ${error.errno}"
            }
        }
    }
}
