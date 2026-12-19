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
}
