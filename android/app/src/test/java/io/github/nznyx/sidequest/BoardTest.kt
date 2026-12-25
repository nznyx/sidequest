package io.github.nznyx.sidequest

import java.time.Instant
import java.time.ZoneId
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BoardTest {
    @Test fun widgetShowsActivePersonalAndSharedMissionsInDeadlineOrder() {
        val board = Board(JSONObject("""
            {"user":1,"users":[{"id":1,"name":"Саша"},{"id":2,"name":"Катя"}],"timeZone":"Europe/Moscow",
             "missions":[
                {"id":1,"title":"Без срока","assignee":1,"status":"taken","due":null},
                {"id":2,"title":"Личная","assignee":2,"status":"taken","due":9},
                {"id":3,"title":"Вместе","assignee":2,"together":true,"status":"taken","due":10},
                {"id":4,"title":"История","assignee":1,"status":"done","due":8},
                {"id":5,"title":"Срочная","assignee":1,"status":"taken","due":7,"inside":{"label":"Кухня"}}
             ]}
        """))
        assertEquals(listOf(5L, 3L, 1L), board.mine.map { it.id })
        assertEquals("Кухня", board.mine.first().place)
        assertEquals(listOf(5L, 2L, 3L, 1L), board.active.map { it.id })
    }

    @Test fun deadlinesUseServerZoneAcrossMidnight() {
        val zone = ZoneId.of("Europe/Moscow")
        val now = Instant.parse("2030-01-02T20:45:00Z")
        assertEquals("Сегодня, 23:45", deadline(now.toEpochMilli(), zone, now))
        assertEquals("Завтра, 00:15", deadline(now.plusSeconds(1800).toEpochMilli(), zone, now))
        assertEquals("Без срока", deadline(0, zone, now))
    }

    @Test fun onlyHttpsOriginsInRelease() {
        assertEquals("https://example.org:8443", serverOrigin("https://example.org:8443/", false))
        for (invalid in listOf("https://host/path", "http://127.0.0.1:4173", "https://a@b", "https://host?key=value")) {
            assertThrows(IllegalArgumentException::class.java) { serverOrigin(invalid, false) }
        }
    }
}
