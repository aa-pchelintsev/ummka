package muxx.ummka

import android.app.NotificationManager
import android.content.Context
import android.os.SystemClock

internal fun checkPushAccounts(app: Context, port: String, vault: (String) -> Unit) {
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
    check(!PushAccounts.sync("lost"))
    check(PushAccounts.sync(""))
    check(PushAccounts.sync("initial"))
    check(PushAccounts.registered(north) && PushAccounts.registered(south))
    send(north)
    send(south)
    waitFor(2)
    check(manager.activeNotifications.all { it.tag?.matches(Regex("push[.][0-9a-f]{64}")) == true })
    check(manager.activeNotifications.map { it.notification.contentIntent }.distinct().size == 2)
    val sessions = SessionVault(app)
    check(sessions.pushCards(north, "") == post)
    sessions.pushCards(north, post)
    waitFor(1)
    check(sessions.pushCards(south, "") == post)
    check(PushAccounts.sync("renewed"))
    waitFor(0)
    check(!PushAccounts.registered(north) && !PushAccounts.registered(south))
    check(PushAccounts.registered("c".repeat(64)) && PushAccounts.registered("d".repeat(64)))
    check(PushAccounts.sync(""))
    check(!PushAccounts.registered("c".repeat(64)))
    check(PushAccounts.sync("initial"))
    vault("stale:$port")
    check(PushAccounts.sync("initial"))
    vault("logout:$port")
    check(!PushAccounts.registered(north) && PushAccounts.registered(south))
    vault("unpush:$port")
    check(!PushAccounts.registered(north) && !PushAccounts.registered(south))
}
