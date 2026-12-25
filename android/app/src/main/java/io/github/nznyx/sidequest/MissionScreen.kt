package io.github.nznyx.sidequest

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.*
import kotlinx.coroutines.*
import org.json.*
import java.time.*

@Composable
fun Detail(vm: Inbox, b: Board, m: Mission) {
    val c = LocalContext.current
    val can = !m.done && m.mine(b.user)
    var cancel by remember { mutableStateOf(false) }
    Header("Миссия", { vm.open() }) {
        if (!m.done) Tool(R.drawable.ic_pencil, "Редактировать") {
            vm.editorSource = m
            vm.editing = true
        }
        if (!m.done && m.raw.getInt("author") == b.user)
            Tool(R.drawable.ic_trash2, "Отменить миссию", pink) { cancel = true }
    }
    if (cancel) AlertDialog(onDismissRequest = { cancel = false }, title = { Text("Отменить миссию?") },
        text = { Text(m.title) }, confirmButton = { TextButton(onClick = {
            cancel = false
            vm.change(m, "cancel")
        }) { Text("Отменить миссию") } },
        dismissButton = { TextButton(onClick = { cancel = false }) { Text("Назад") } })
    Column(Modifier.fillMaxHeight().padding(bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            val image by produceState<ImageBitmap?>(null, m.id, m.raw.getInt("version"), m.done) {
                value = null
                if (!m.done) value = withContext(Dispatchers.IO) {
                    runCatching {
                        val bytes = Base64.decode(Api.preview(c, m), Base64.DEFAULT)
                        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
                    }.getOrNull()
                }
            }
            image?.let { Image(it, m.title + ", " + deadline(m.due, b.zone) + ", " + m.place, Modifier.fillMaxWidth().clip(edge).clickable { MapActivity.open(c, m.id) }) }
            if (image == null) {
                Text(m.title, fontWeight = FontWeight.Bold, fontSize = 25.sp, lineHeight = 30.sp)
                Text(if (m.done) "Выполнено" else deadline(m.due, b.zone), color = if (m.done) mint else Color.White)
                if (m.place.isNotBlank()) Text(m.place, color = dim)
            }
            Text(m.category.name + "   ·   " + b.who(m), color = Color(m.category.color))
            val address = m.raw.optJSONObject("place")?.optString("address").orEmpty()
            if (address.isNotBlank()) Text(address, color = dim)
            if (m.raw.optString("note").isNotBlank()) Text(m.raw.getString("note"))
            Column {
                m.items.forEachIndexed { index, item ->
                    val checked = item.optBoolean("done")
                    Row(Modifier.fillMaxWidth().clickable(enabled = can && !vm.busy) { vm.change(m, "toggle", index) }
                        .padding(vertical = 11.dp), verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked, null, enabled = can)
                        Text(item.getString("name") + if (item.optBoolean("optional")) "  ·  Если будет" else "",
                            Modifier.padding(start = 12.dp), color = if (checked) dim else Color.White)
                    }
                }
            }
            if (!m.done) OutlinedButton(onClick = { MapActivity.open(c, m.id) }, shape = edge) {
                val files = m.raw.optInt("photo") == 1 || m.raw.objects("documents").isNotEmpty()
                Symbol(R.drawable.ic_map)
                Text(if (files) "  Карта и вложения" else "  Открыть на карте", color = Color.White)
            }
        }
        if (can) {
            val ready = m.items.all { it.optBoolean("optional") || it.optBoolean("done") }
            Primary(if (ready) "Выполнить миссию" else "Отметьте обязательные пункты", ready && !vm.busy) {
                vm.change(m, "finish")
            }
        }
    }
}

@Composable
private fun Choice(active: Boolean, label: String, onClick: () -> Unit) {
    FilterChip(active, onClick, label = { Text(label) }, shape = edge,
        colors = FilterChipDefaults.filterChipColors(selectedContainerColor = pink, selectedLabelColor = ink))
}

@Composable
fun Editor(vm: Inbox, board: Board, old: Mission?) {
    val c = LocalContext.current
    val raw = old?.raw
    var title by rememberSaveable { mutableStateOf(old?.title.orEmpty()) }
    var note by rememberSaveable { mutableStateOf(raw?.optString("note").orEmpty()) }
    var kind by rememberSaveable { mutableStateOf(old?.type ?: "other") }
    var who by rememberSaveable { mutableIntStateOf(if (old?.together == true) 0 else old?.assignee ?: board.user) }
    var due by rememberSaveable { mutableLongStateOf(old?.due ?: 0) }
    var warmth by rememberSaveable { mutableIntStateOf(raw?.optInt("warmth", 2) ?: 2) }
    var lead by rememberSaveable { mutableIntStateOf(raw?.optInt("lead") ?: 0) }
    var lines by rememberSaveable { mutableStateOf(old?.items.orEmpty().joinToString("\n") { it.getString("name") }) }
    val places = remember(old) {
        val known = board.data.getJSONObject("places")
        val fav = board.data.getJSONObject("favorites")
        (known.keys().asSequence().mapNotNull { known.optJSONObject(it) }.toList() +
            listOf("family", "personal").flatMap { fav.optJSONObject(it)?.objects("points").orEmpty() })
    }
    var place by rememberSaveable(places.map { it.toString() }) { mutableIntStateOf(if (old?.place.isNullOrBlank()) -1 else -2) }
    val author = raw?.optInt("author") ?: board.user
    val partner = board.names.keys.firstOrNull { it != author }
    val locked = raw?.optBoolean("assigneeLocked") == true
    Header(if (old == null) "Новая миссия" else "Редактирование", { vm.editing = false })
    Column(Modifier.fillMaxHeight().padding(bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(title, { title = it.take(90) }, Modifier.fillMaxWidth(), label = { Text("Что сделать?") }, singleLine = true)
            Text("Исполнитель", color = dim)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (!locked && partner != null) Choice(who == 0, "Вместе") { who = 0 }
                board.names.forEach { (id, name) ->
                    if (!locked || id == who) Choice(who == id, if (id == board.user) "Я" else name) { who = id }
                }
            }
            Text("Категория", color = dim)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                categories.forEach { (id, category) -> Choice(kind == id, category.name) { kind = id } }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedButton(onClick = {
                    val t = (if (due == 0L) ZonedDateTime.now(board.zone).plusHours(1)
                        else Instant.ofEpochMilli(due).atZone(board.zone))
                    DatePickerDialog(c, { _, y, month, day ->
                        TimePickerDialog(c, { _, h, min ->
                            due = ZonedDateTime.of(y, month + 1, day, h, min, 0, 0, board.zone).toInstant().toEpochMilli()
                        }, t.hour, t.minute, true).show()
                    }, t.year, t.monthValue - 1, t.dayOfMonth).show()
                }, shape = edge) {
                    Symbol(R.drawable.ic_calendardays)
                    Text("  " + if (due == 0L) "Указать срок" else deadline(due, board.zone), color = Color.White)
                }
                if (due != 0L) Tool(R.drawable.ic_x, "Убрать срок") { due = 0; lead = 0 }
            }
            if (due != 0L && board.data.optBoolean("bot")) {
                Text("Напомнить в Telegram", color = dim)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf(0,5,10,15,30,60,120,1440).forEach { n ->
                        Choice(lead == n, when (n) {
                            0 -> "Нет"
                            1440 -> "За сутки"
                            else -> if (n >= 60) "За ${n/60} ч" else "За $n мин"
                        }) { lead = n }
                    }
                }
            }
            Text("Место", color = dim)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Choice(place == -1, "Без места") { place = -1 }
                if (!old?.place.isNullOrBlank()) Choice(place == -2, old.place) { place = -2 }
                places.forEachIndexed { i, p -> Choice(place == i, p.getString("name")) { place = i } }
            }
            OutlinedTextField(note, { note = it.take(800) }, Modifier.fillMaxWidth(), label = { Text("Подробности") })
            OutlinedTextField(lines, { lines = it }, Modifier.fillMaxWidth(), label = { Text("Список, один пункт в строке") }, minLines = 2)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                for (n in 1..3) Choice(n == warmth, "♥".repeat(n)) { warmth = n }
            }
        }
        Primary(if (old == null) "Создать миссию" else "Сохранить", !vm.busy && title.isNotBlank()) {
            val body = JSONObject().put("title", title.trim()).put("note", note).put("type", kind)
                .put("assignee", if (who == 0) partner else who)
                .put("together", who == 0).put("warmth", warmth)
            if (due != 0L) {
                body.put("due", due)
                if (lead > 0) body.put("lead", lead)
            }
            if (old != null) {
                body.put("id", old.id).put("version", old.raw.getInt("version"))
                if (place == -2) body.put("place", old.raw.optJSONObject("place")).put("inside", old.raw.optJSONObject("inside"))
            }
            if (place >= 0) body.put("place", places[place])
            val items = JSONArray()
            val originals = old?.items.orEmpty().withIndex().toMutableList()
            lines.lines().map { it.trim() }.filter { it.isNotBlank() }.forEach { name ->
                val item = JSONObject().put("name", name)
                originals.firstOrNull { it.value.getString("name") == name }?.let {
                    item.put("original", it.index).put("optional", it.value.optBoolean("optional"))
                    originals.remove(it)
                }
                items.put(item)
            }
            body.put("items", items)
            vm.sync(if (old == null) "missions" else "edit", body) {
                vm.editing = false
                if (old == null) { vm.tab = if (who == board.user || who == 0) 0 else 1; vm.message = "Миссия создана" }
            }
        }
    }
}
