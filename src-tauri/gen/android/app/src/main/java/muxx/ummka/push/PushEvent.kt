package muxx.ummka.push

import java.security.MessageDigest

private val eventId = Regex("[a-zA-Z0-9_-]{16,128}")

internal data class Destination(val registration: String, val post: String)
internal data class PushEvent(val id: String, val title: String?, val body: String?, val destination: Destination? = null) {
    // Android can log notification tags and intent actions.
    val tag = destination?.let {
        val key = "${it.registration}.${it.post}.$id".toByteArray()
        "push." + MessageDigest.getInstance("SHA-256").digest(key).toHexString()
    } ?: id
}

internal fun destination(registration: String?, post: String?): Destination? {
    if (registration == null || !Regex("[0-9a-f]{64}").matches(registration)) return null
    if (post == null || !Regex("[a-z0-9]{26}").matches(post)) return null
    return Destination(registration, post)
}

internal fun pushEvent(data: Map<String, String>): PushEvent? {
    if (data["type"] != "message") return null
    val id = data["event_id"]?.takeIf(eventId::matches) ?: return null
    val target = if ("registration_id" in data || "post_id" in data) {
        destination(data["registration_id"], data["post_id"]) ?: return null
    } else null
    // Preview fields are an explicit pair. Ignore legacy text and partial previews.
    val title = data["preview_title"]?.takeIf { it.isNotBlank() }
    val body = data["preview_body"]?.takeIf { it.isNotBlank() }
    if (title == null || body == null) return PushEvent(id, null, null, target)
    return PushEvent(id, title, body, target)
}
