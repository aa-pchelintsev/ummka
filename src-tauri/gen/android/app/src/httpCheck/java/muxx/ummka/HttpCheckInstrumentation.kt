package muxx.ummka

import android.app.Activity
import android.app.Instrumentation
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.net.ConnectivityManager
import android.os.Bundle
import android.util.Base64
import android.util.Log
import androidx.annotation.Keep
import java.io.File
import java.security.KeyStore
import java.util.UUID

class HttpCheckAdmin : DeviceAdminReceiver()

class HttpCheckInstrumentation : Instrumentation() {
    private external fun runChecks(ports: String, registryPath: String, accountPort: Int)
    private external fun runCardRaster(base: String, password: String, pem: String, api: Int): String
    private external fun checkWebpFrames(directory: String)
    private external fun checkVault(phase: String)
    private lateinit var arguments: Bundle

    @Keep
    private fun reportStage(stage: String) {
        sendStatus(1, Bundle().apply { putString("ummka_stage", stage) })
    }

    override fun onCreate(arguments: Bundle?) {
        super.onCreate(arguments)
        this.arguments = requireNotNull(arguments)
        start()
    }

    override fun onStart() {
        val result = Bundle()
        try {
            // The target application initializes the native verifier on its main thread.
            val phase = arguments.getString("vault")
            if (phase == null) reportStage("activity-idle")
            waitForIdleSync()
            if (arguments.getString("checkpoint") == "permalink") {
                result.putString("checkpoint", "permalink")
                finish(Activity.RESULT_OK, result)
                return
            }
            val app = targetContext
            if (arguments.getString("checkpoint") == "legacy-gallery") {
                check(!androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.isPhotoPickerAvailable(app))
                val intent = DocumentPicker.galleryIntent(app, 2)
                check(intent.action == android.content.Intent.ACTION_OPEN_DOCUMENT)
                check(intent.hasCategory(android.content.Intent.CATEGORY_OPENABLE))
                check(intent.getStringArrayExtra(android.content.Intent.EXTRA_MIME_TYPES)?.toSet() == setOf("image/*", "video/*"))
                check(!intent.getBooleanExtra(android.content.Intent.EXTRA_ALLOW_MULTIPLE, false))
                result.putString("legacyGallery", "single-openable-media")
                finish(Activity.RESULT_OK, result)
                return
            }
            arguments.getString("cardRasterBase")?.let { base ->
                val password = requireNotNull(arguments.getString("cardRasterPassword"))
                val pem = String(Base64.decode(requireNotNull(arguments.getString("cardRasterCa")), Base64.DEFAULT))
                val evidence = runCardRaster(base, password, pem, android.os.Build.VERSION.SDK_INT)
                check(evidence.endsWith("PASS")) { evidence }
                result.putString("cardRaster", evidence)
                finish(Activity.RESULT_OK, result)
                return
            }
            if (arguments.getString("checkpoint") == "pdfium-offline") {
                check(app.getSystemService(ConnectivityManager::class.java).activeNetwork == null) {
                    "The PDFium test requires a disconnected device"
                }
                System.loadLibrary("pdfium")
                checkWebpFrames(app.cacheDir.absolutePath)
                result.putString("webp", "frames-offline")
                result.putString("pdfium", "loaded-offline")
                finish(Activity.RESULT_OK, result)
                return
            }
            arguments.getString("pdf")?.let { fixture ->
                val wideImage = requireNotNull(arguments.getString("wideImage"))
                val unicode = requireNotNull(arguments.getString("unicodePdf"))
                val omitted = requireNotNull(arguments.getString("omittedPdf"))
                checkPdfService(app, Base64.decode(fixture, Base64.DEFAULT), Base64.decode(wideImage, Base64.DEFAULT),
                    Base64.decode(unicode, Base64.DEFAULT), Base64.decode(omitted, Base64.DEFAULT))
                val image = requireNotNull(arguments.getString("image"))
                checkImageService(app, android.util.Base64.decode(image, android.util.Base64.DEFAULT))
                result.putString("image", "PASS")
                result.putString("pdf", "PASS")
                finish(Activity.RESULT_OK, result)
                return
            }
            if (phase != null) {
                val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
                val alias = "${app.packageName}.mattermost.sessions.v1"
                if (phase == "seed") check(!keys.containsAlias(alias))
                checkVault(phase)
                check(keys.getKey(alias, null)?.let { it.encoded == null } == true)
                if (phase == "confirm") {
                    val dir = java.io.File(app.cacheDir, "composer-camera")
                    dir.mkdirs()
                    java.io.File(dir, "IMG_orphan.jpg").writeBytes(byteArrayOf(1, 2, 3))
                    keys.deleteEntry(alias)
                    checkVault("missing_key")
                    check(!keys.containsAlias(alias))
                }
                result.putString("phase", "$phase ${android.os.Process.myPid()}")
                finish(Activity.RESULT_OK, result)
                return
            }
            checkAppUpdateInstaller(app)
            if (arguments.getString("checkpoint") == "app-update") {
                result.putString("checkpoint", "app-update")
                finish(Activity.RESULT_OK, result)
                return
            }
            reportStage("install-ca")
            val policies = app.getSystemService(DevicePolicyManager::class.java)
            val admin = ComponentName(app, HttpCheckAdmin::class.java)
            val ca = Base64.decode(requireNotNull(arguments.getString("ca")), Base64.DEFAULT)
            check(policies.installCaCert(admin, ca))
            val workspace = File(app.cacheDir, "ummka-storage-" + UUID.randomUUID())
            check(workspace.mkdir())
            val registry = File(workspace, "installations.sqlite")
            try {
                reportStage("push-accounts")
                checkPushAccounts(app, requireNotNull(arguments.getString("ports")).substringBefore(','), ::checkVault, ::reportStage)
                reportStage("native-setup")
                runChecks(requireNotNull(arguments.getString("ports")), registry.absolutePath, requireNotNull(arguments.getString("accountPort")).toInt())
            } finally {
                check(workspace.deleteRecursively())
            }
            result.putString("result", "PASS")
            finish(Activity.RESULT_OK, result)
        } catch (error: Throwable) {
            result.putString("error", Log.getStackTraceString(error))
            finish(Activity.RESULT_CANCELED, result)
        }
    }
}
