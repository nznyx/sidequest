package io.github.nznyx.sidequest

import java.net.URI
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.json.JSONObject

fun serverOrigin(text: String, debug: Boolean): String {
    val url = runCatching { URI(text.trim().trimEnd('/')) }.getOrNull()
    require(url != null && url.host != null && url.userInfo == null && url.rawPath.isEmpty()
        && url.rawQuery == null && url.fragment == null && url.port != 0 && url.port <= 65535
        && (url.scheme == "https" || (debug && url.scheme == "http" && url.host == "127.0.0.1"))) {
        "Укажите адрес сервера https://… без пути"
    }
    return url.toASCIIString()
}

fun deadline(ms: Long, zone: ZoneId, now: Instant = Instant.now()): String {
    if (ms == 0L) return "Без срока"
    val t = Instant.ofEpochMilli(ms).atZone(zone)
    val today = now.atZone(zone).toLocalDate()
    val day = when (t.toLocalDate()) {
        today -> "Сегодня"
        today.plusDays(1) -> "Завтра"
        today.minusDays(1) -> "Вчера"
        else -> t.format(DateTimeFormatter.ofPattern("d MMM", Locale.forLanguageTag("ru")))
    }
    return day + ", " + t.format(DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT))
}

data class Mission(
    val id: Long, val title: String, val assignee: Int, val together: Boolean,
    val due: Long, val done: Boolean, val raw: JSONObject
) {
    val place get() = raw.optJSONObject("inside")?.optString("label")
        ?: raw.optJSONObject("place")?.optString("name").orEmpty()
    val type get() = raw.getString("type")
    fun mine(user: Int) = assignee == user || together
    val items get() = raw.objects("items")
}

fun JSONObject.objects(key: String) = optJSONArray(key)?.let { a ->
    List(a.length()) { a.getJSONObject(it) }
}.orEmpty()

data class Board(val data: JSONObject) {
    val user = data.getInt("user")
    val names = data.objects("users").associate { it.getInt("id") to it.getString("name") }
    val zone = ZoneId.of(data.getString("timeZone"))
    val all = data.objects("missions").map {
        Mission(it.getLong("id"), it.getString("title"), it.getInt("assignee"),
            it.optBoolean("together"), it.optLong("due"), it.getString("status") == "done", it)
    }
    val active = all.filterNot { it.done }.sortedBy { if (it.due == 0L) Long.MAX_VALUE else it.due }
    val mine = active.filter { it.mine(user) }
    fun who(m: Mission) = if (m.together) "Вместе" else names[m.assignee].orEmpty()
}
