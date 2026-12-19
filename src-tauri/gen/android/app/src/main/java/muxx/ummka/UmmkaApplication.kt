package muxx.ummka

import android.app.Application
import android.os.Process

open class UmmkaApplication : Application() {
    private external fun initializeHttp(allowCleartext: Boolean)
    private external fun initializePdfClient(client: PdfClient)
    private external fun initializeSessionVault(vault: SessionVault)

    private external fun initializeDocumentResolver(resolver: DeviceDocuments)

    internal open fun schedulePushSync(): Boolean = PushAccounts.schedule(this)

    override fun onCreate() {
        super.onCreate()
        // The isolated PDF service has its own UID and receives only file descriptors.
        if (!Process.isApplicationUid(Process.myUid())) return
        System.loadLibrary("ummka_lib")
        initializeHttp(BuildConfig.DEBUG)
        initializeSessionVault(SessionVault(this))
        initializeDocumentResolver(DeviceDocuments(contentResolver))
        initializePdfClient(PdfClient(this))
        PushAccounts.worker.execute { runCatching { PushAccounts.prune(this) } }
    }
}
