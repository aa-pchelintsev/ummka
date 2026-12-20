package muxx.ummka

import android.app.NotificationManager
import android.content.Context
import android.os.SystemClock
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal fun checkPushAccounts(app: Context, port: String, vault: (String) -> Unit, stage: (String) -> Unit) {
    val north = "a".repeat(64)
    val south = "b".repeat(64)
    val post = "p".repeat(26)
    val manager = app.getSystemService(NotificationManager::class.java)
    fun send(id: String) = app.presentPush(mapOf(
        "type" to "message", "event_id" to "message_00000001", "registration_id" to id, "post_id" to post
    ))
    fun waitFor(count: Int) {
        val deadline = SystemClock.elapsedRealtime() + 5000
        while (manager.activeNotifications.size != count && SystemClock.elapsedRealtime() < deadline) {
            SystemClock.sleep(50)
        }
        check(manager.activeNotifications.size == count)
    }
    vault("push:$port")
    check(PushAccounts.sync("stop"))
    check(!PushAccounts.registered(north) && !PushAccounts.registered(south))
    vault("enable:$port")
    for (mode in listOf("stop", "late", "timeout")) {
        stage("push-$mode")
        val stopped = AtomicBoolean()
        val running = PushAccounts.worker.submit<Boolean> { PushAccounts.sync(mode, stopped) }
        vault("held:$port")
        if (mode == "stop") stopped.set(true) else vault("unpush:$port")
        if (mode != "timeout") vault("release:$port")
        check(!running.get(15, TimeUnit.SECONDS))
        if (mode == "stop") {
            check(!PushAccounts.sync("")) // ETag conflict, then proxy rejects DELETE.
            check(PushAccounts.registered(north))
            check(PushAccounts.sync(""))
            check(!PushAccounts.registered(north))
        } else {
            vault("deleted:$port")
            vault("push:$port")
        }
    }
    stage("push-accounts")
    check(!PushAccounts.sync("lost"))
    vault("reject-probe:$port")
    check(!PushAccounts.sync("initial"))
    vault("allow-probe:$port")
    check(PushAccounts.sync(""))
    vault("deleted:$port")
    stage("push-probe")
    check(PushAccounts.sync("initial"))
    vault("reject-probe:$port")
    check(!PushAccounts.sync("initial"))
    check(PushAccounts.registered(north) && PushAccounts.registered(south))
    vault("allow-probe:$port")
    check(PushAccounts.sync(""))
    vault("deleted:$port")
    stage("push-rollback")
    check(PushAccounts.sync("initial"))
    val application = app.applicationContext as HttpCheckApplication
    application.acceptPushSync = false
    try {
        vault("refusal:$port")
    } finally {
        application.acceptPushSync = true
    }
    vault("rollback:$port")
    check(PushAccounts.registered(north))
    check(PushAccounts.sync("initial"))
    vault("bound:$port")
    stage("push-lookup")
    check(PushAccounts.registered(north) && PushAccounts.registered(south))
    send(north)
    stage("push-display")
    send(south)
    waitFor(2)
    stage("push-tags")
    check(manager.activeNotifications.all { it.tag?.matches(Regex("push[.][0-9a-f]{64}")) == true })
    check(manager.activeNotifications.map { it.notification.contentIntent }.distinct().size == 2)
    stage("push-read")
    val sessions = SessionVault(application)
    check(sessions.pushCards(north, "") == post)
    stage("push-remove")
    sessions.pushCards(north, post)
    waitFor(1)
    check(sessions.pushCards(south, "") == post)
    stage("push-repeat")
    send(north)
    waitFor(2)
    stage("push-commit")
    vault("interrupted:$port")
    check(manager.activeNotifications.size == 2)
    stage("push-prune")
    PushAccounts.prune(app)
    waitFor(1)
    check(sessions.pushCards(south, "") == post)
    stage("push-restore")
    vault("restore:$port")
    stage("push-renew")
    check(PushAccounts.sync("renewed"))
    waitFor(0)
    check(!PushAccounts.registered(north) && !PushAccounts.registered(south))
    check(PushAccounts.registered("c".repeat(64)) && PushAccounts.registered("d".repeat(64)))
    check(PushAccounts.sync(""))
    check(!PushAccounts.registered("c".repeat(64)))
    check(PushAccounts.sync("initial"))
    stage("push-handoff")
    val changing = PushAccounts.worker.submit<Boolean> { PushAccounts.sync("handoff") }
    vault("held:$port")
    vault("replace:$port")
    vault("release:$port")
    check(changing.get(10, TimeUnit.SECONDS))
    check(PushAccounts.registered("e".repeat(64)))
    vault("original:$port")
    vault("stale:$port")
    check(PushAccounts.sync("initial"))
    stage("push-marker")
    vault("marker:$port")
    stage("push-cleanup")
    vault("cleanup:$port")
    check(!PushAccounts.registered(north))
    check(PushAccounts.sync("initial"))
    check(PushAccounts.registered(north))
    stage("push-logout")
    val held = PushAccounts.worker.submit<Boolean> { PushAccounts.sync("timeout") }
    vault("held:$port")
    vault("logout:$port")
    check(!held.get(10, TimeUnit.SECONDS))
    check(!PushAccounts.registered(north) && PushAccounts.registered(south))
    vault("unpush:$port")
    check(!PushAccounts.registered(north) && !PushAccounts.registered(south))
}
