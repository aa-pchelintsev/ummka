package muxx.ummka.push

private val eventId = Regex("[a-zA-Z0-9_-]{16,128}")

internal data class PushEvent(val id: String, val title: String?, val body: String?)

internal fun pushEvent(data: Map<String, String>): PushEvent? {
    if (data["type"] != "message") return null
    val id = data["event_id"]?.takeIf(eventId::matches) ?: return null
    // Preview fields are an explicit pair. Ignore legacy text and partial previews.
    val title = data["preview_title"]?.takeIf { it.isNotBlank() }
    val body = data["preview_body"]?.takeIf { it.isNotBlank() }
    if (title == null || body == null) return PushEvent(id, null, null)
    return PushEvent(id, title, body)
}
