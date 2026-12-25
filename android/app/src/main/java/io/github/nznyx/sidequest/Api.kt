package io.github.nznyx.sidequest

import android.content.Context
import android.webkit.CookieManager
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

class ApiError(val status: Int, message: String) : IOException(message)

// Network I/O is called only on IO threads. Serialize account changes with widget refreshes.
object Api {
    private fun prefs(c: Context) = c.getSharedPreferences("account", Context.MODE_PRIVATE)
    fun server(c: Context) = prefs(c).getString("server", null) ?: BuildConfig.SERVER

    private fun request(server: String, path: String, body: JSONObject?): String {
        val cookies = CookieManager.getInstance()
        val conn = URL("$server/api/$path").openConnection() as HttpURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 10000
            conn.readTimeout = 20000
            conn.setRequestProperty("X-Sidequest", "1")
            cookies.getCookie(server)?.let { conn.setRequestProperty("Cookie", it) }
            if (body != null) {
                conn.requestMethod = "POST"
                conn.setRequestProperty("Content-Type", "application/json")
                conn.doOutput = true
                conn.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            val status = conn.responseCode
            if (status !in 200..299) {
                val msg = conn.errorStream?.bufferedReader()?.use { it.readText() }
                throw ApiError(status, runCatching { JSONObject(msg!!).getString("error") }
                    .getOrDefault("Ошибка сервера ($status)"))
            }
            conn.getHeaderField("Set-Cookie")?.let {
                cookies.setCookie(server, it)
                cookies.flush()
            }
            return conn.inputStream.bufferedReader().use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }

    @Synchronized
    fun sync(c: Context, path: String = "state", body: JSONObject? = null,
             address: String = server(c)): Board? {
        if (address.isBlank() && path == "state") {
            MissionWidget.render(c, null)
            return null
        }
        val origin = serverOrigin(address, BuildConfig.DEBUG)
        val raw = try {
            request(origin, path, body)
        } catch (e: ApiError) {
            if (e.status == 401) MissionWidget.render(c, null)
            throw e
        }
        val state = if (raw.trim() == "null") null else Board(JSONObject(raw))
        if (path == "login" && state != null) prefs(c).edit().putString("server", origin).apply()
        MissionWidget.render(c, state)
        return state
    }

    fun preview(c: Context, mission: Mission): String =
        request(server(c), "preview", JSONObject().put("id", mission.id).put("version", mission.raw.getInt("version")))
}
