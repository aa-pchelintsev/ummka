package muxx.ummka.push

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PushEventTest {
    private val id = "daily_0123456789-abc"
    private val data = mapOf("type" to "message", "event_id" to id)

    @Test fun onlyMessageIdentifiersBecomeNotificationTags() {
        assertNull(pushEvent(data - "event_id"))
        assertNull(pushEvent(data + ("type" to "clear")))
        for (invalid in listOf("short", "a".repeat(129), "$id/", "$id\n")) {
            assertNull(pushEvent(data + ("event_id" to invalid)))
        }
    }

    @Test fun requiresAnExplicitCompletePreview() {
        val generic = PushEvent(id, null, null)
        assertEquals(generic, pushEvent(data + ("message" to "unused")))
        val titled = data + ("preview_title" to "Team")
        assertEquals(generic, pushEvent(titled))
        assertEquals(generic, pushEvent(titled + ("preview_body" to " ")))
        assertEquals(PushEvent(id, "Team", "Hello"), pushEvent(titled + ("preview_body" to "Hello")))
    }

    @Test fun targetsRequireAnExactPairAndSeparateAccountsWithTheSameEvent() {
        val registration = "a".repeat(64)
        val post = "p".repeat(26)
        val addressed = data + mapOf("registration_id" to registration, "post_id" to post)
        assertNull(pushEvent(addressed - "registration_id"))
        assertNull(pushEvent(addressed - "post_id"))
        assertNull(pushEvent(addressed + ("registration_id" to registration.uppercase())))
        assertNull(pushEvent(addressed + ("post_id" to "../$post")))
        val target = requireNotNull(pushEvent(addressed))
        assertEquals(Destination(registration, post), target.destination)
        check(!target.tag.contains(registration) && !target.tag.contains(post))
        assertEquals(target.tag, pushEvent(addressed)?.tag)
        check(target.tag != pushEvent(addressed + ("registration_id" to "b".repeat(64)))?.tag)
    }
}
