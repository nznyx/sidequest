package io.github.nznyx.sidequest

import android.app.Application
import android.appwidget.AppWidgetManager
import android.content.*
import android.os.Bundle
import androidx.activity.*
import androidx.activity.compose.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.lifecycle.*
import kotlinx.coroutines.*
import org.json.JSONObject

val ink = Color(0xff151621)
val panel = Color(0xff242635)
val dim = Color(0xffb6b7cd)
val pink = Color(0xffff6d9e)
val mint = Color(0xff59e0c3)
val edge = RoundedCornerShape(8.dp)
val condensed = FontFamily(Font(R.font.oswald))
private val scheme = darkColorScheme(primary = pink, onPrimary = ink, background = ink,
    surface = ink, surfaceVariant = panel, onSurface = Color.White, onBackground = Color.White)

class Inbox(app: Application) : AndroidViewModel(app) {
    val context: Application get() = getApplication()
    var board by mutableStateOf<Board?>(null)
    var loading by mutableStateOf(true)
    var busy by mutableStateOf(false)
    var message by mutableStateOf("")
    var selected by mutableLongStateOf(0)
    var editing by mutableStateOf(false)
    var profile by mutableStateOf(false)
    var tab by mutableIntStateOf(0)
    var editorSource by mutableStateOf<Mission?>(null)

    fun open(id: Long = 0) {
        profile = false
        selected = id.coerceAtLeast(0)
        editorSource = null
        editing = id == MissionWidget.NEW
    }

    fun sync(path: String = "state", body: JSONObject? = null, address: String = Api.server(context),
             after: () -> Unit = {}) {
        if (busy) return
        busy = true
        viewModelScope.launch {
            try {
                val signedIn = board != null
                board = withContext(Dispatchers.IO) { Api.sync(context, path, body, address) }
                if (board == null && signedIn) open()
                after()
            } catch (e: ApiError) {
                if (e.status == 401) { board = null; open() }
                if (e.status == 409) {
                    editing = false
                    runCatching { board = withContext(Dispatchers.IO) { Api.sync(context) } }
                }
                message = e.message.orEmpty()
            } catch (e: IllegalArgumentException) {
                message = e.message.orEmpty()
            } catch (e: Exception) {
                message = "Не удалось связаться с Sidequest. Проверьте адрес и сеть."
            } finally {
                loading = false
                busy = false
            }
        }
    }

    fun change(m: Mission, action: String, index: Int = -1) {
        val args = JSONObject().put("action", action).put("id", m.id).put("version", m.raw.getInt("version"))
        if (index >= 0) args.put("index", index)
        sync("change", args) {
            if (action != "toggle") {
                open()
                message = if (action == "finish") "Миссия выполнена" else "Миссия отменена"
            }
        }
    }

    fun pin() {
        val manager = AppWidgetManager.getInstance(context)
        if (!manager.isRequestPinAppWidgetSupported ||
            !manager.requestPinAppWidget(ComponentName(context, MissionWidget::class.java), null, null))
            message = "Добавьте Sidequest через меню виджетов рабочего стола."
    }
}

class MainActivity : ComponentActivity() {
    private val vm: Inbox by viewModels()
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(android.graphics.Color.TRANSPARENT))
        if (savedInstanceState == null) vm.open(intent.getLongExtra(MissionWidget.OPEN, 0))
        setContent {
            val font = FontFamily(Font(R.font.onest))
            MaterialTheme(colorScheme = scheme) {
                ProvideTextStyle(LocalTextStyle.current.copy(fontFamily = font)) { App(vm) }
            }
        }
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        vm.open(intent.getLongExtra(MissionWidget.OPEN, 0))
        vm.tab = 0
    }
    override fun onResume() {
        super.onResume()
        vm.sync()
    }
}

@Composable
fun Symbol(icon: Int, label: String? = null, tint: Color = Color.White, size: Int = 22) {
    Icon(painterResource(icon), label, Modifier.size(size.dp), tint)
}
@Composable
fun Tool(icon: Int, label: String, tint: Color = Color.White, click: () -> Unit) {
    IconButton(onClick = click) { Symbol(icon, label, tint) }
}
@Composable
fun Header(title: String, back: () -> Unit, actions: @Composable RowScope.() -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Tool(R.drawable.ic_arrowleft, "Назад", click = back)
        Text(title, Modifier.weight(1f), fontSize = 21.sp, fontWeight = FontWeight.Bold)
        actions()
    }
}
@Composable
fun Primary(label: String, enabled: Boolean, click: () -> Unit) {
    Button(onClick = click, enabled = enabled, shape = edge,
        modifier = Modifier.fillMaxWidth().height(52.dp)) {
        Text(label, fontWeight = FontWeight.Bold, fontSize = 16.sp)
    }
}
@Composable
fun App(vm: Inbox) {
    val board = vm.board
    val current = board?.all?.find { it.id == vm.selected }
    val host = remember { SnackbarHostState() }
    LaunchedEffect(vm.message) {
        if (vm.message.isNotEmpty()) {
            host.showSnackbar(vm.message)
            vm.message = ""
        }
    }
    val back = { if (vm.editing) vm.editing = false else vm.open() }
    BackHandler(board != null && (vm.editing || vm.profile || vm.selected > 0)) { back() }
    Scaffold(snackbarHost = { SnackbarHost(host) }, contentWindowInsets = WindowInsets.safeDrawing) { p ->
        Box(Modifier.padding(p).fillMaxSize().imePadding(), contentAlignment = Alignment.TopCenter) {
            Column(Modifier.widthIn(max = 660.dp).fillMaxSize().padding(horizontal = 16.dp)) {
                when {
                    vm.loading -> Unit
                    board == null -> Login(vm)
                    vm.profile -> Profile(vm, board)
                    vm.editing -> key(vm.editorSource?.id) { Editor(vm, board, vm.editorSource) }
                    current != null -> key(current.id) { Detail(vm, board, current) }
                    vm.selected > 0 -> { Header("Миссия", back); Text("Миссия больше недоступна.") }
                    else -> ListScreen(vm, board)
                }
            }
            if (vm.busy) LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp))
        }
    }
}

@Composable
fun Login(vm: Inbox) {
    var server by remember { mutableStateOf(Api.server(vm.context)) }
    var name by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var visible by remember { mutableStateOf(false) }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 8.dp, vertical = 42.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Image(painterResource(R.drawable.logo), null, Modifier.size(60.dp))
        Text("SIDEQUEST", fontFamily = condensed, fontSize = 44.sp, lineHeight = 52.sp)
        Text("Войти в команду", color = dim, fontSize = 19.sp)
        OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text("Логин") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii))
        OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text("Пароль") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
            trailingIcon = { Tool(if (visible) R.drawable.ic_eyeoff else R.drawable.ic_eye,
                if (visible) "Скрыть пароль" else "Показать пароль") { visible = !visible } })
        OutlinedTextField(server, { server = it }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text("Сервер Sidequest") }, placeholder = { Text("https://…") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
        Primary("Войти", !vm.busy && name.isNotBlank() && password.isNotEmpty() && server.isNotBlank()) {
            vm.sync("login", JSONObject().put("login", name.trim()).put("password", password), server)
        }
    }
}

@Composable
fun Profile(vm: Inbox, b: Board) {
    Header("Профиль", { vm.open() })
    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(18.dp)) {
        Text(b.names[b.user].orEmpty(), fontSize = 32.sp, fontWeight = FontWeight.Bold)
        Text(Api.server(vm.context) + "\n" + b.zone.id, color = dim)
        Primary("Добавить виджет", true) { vm.pin() }
        Text("На рабочем столе будут видны названия, места и сроки ваших и совместных миссий.", color = dim)
        OutlinedButton(onClick = { vm.sync("logout", JSONObject()) }, enabled = !vm.busy, shape = edge) {
            Text("Выйти")
        }
    }
}

@Composable
fun ListScreen(vm: Inbox, b: Board) {
    val c = LocalContext.current
    Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Image(painterResource(R.drawable.logo), null, Modifier.size(34.dp))
        Text("SIDEQUEST", Modifier.weight(1f), fontFamily = condensed, fontSize = 23.sp)
        Tool(R.drawable.ic_layoutgrid, "Добавить виджет") { vm.pin() }
        Tool(R.drawable.ic_refreshcw, "Обновить") { vm.sync() }
        Tool(R.drawable.ic_circleuserround, "Профиль") { vm.profile = true }
    }
    val missions = when (vm.tab) {
        0 -> b.mine
        1 -> b.active
        else -> b.all.filter { it.done }
    }
    Row(Modifier.padding(top = 22.dp, bottom = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("Миссии", fontWeight = FontWeight.Bold, fontSize = 34.sp)
        Text(missions.size.toString(), Modifier.padding(start = 12.dp).background(pink, edge)
            .padding(horizontal = 9.dp, vertical = 2.dp), color = ink, fontWeight = FontWeight.Bold)
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        listOf("Мои", "Все", "Готово").forEachIndexed { index, title ->
            val selected = index == vm.tab
            Column(Modifier.weight(1f).clickable { vm.tab = index }, horizontalAlignment = Alignment.CenterHorizontally) {
                Text(title, Modifier.padding(vertical = 10.dp), fontWeight = FontWeight.Bold,
                    color = if (selected) Color.White else dim)
                Spacer(Modifier.fillMaxWidth().height(3.dp).background(if (selected) pink else panel))
            }
        }
    }
    Column(Modifier.fillMaxHeight()) {
        Box(Modifier.weight(1f)) {
            if (missions.isEmpty()) {
                Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                    Symbol(R.drawable.ic_listchecks, tint = mint, size = 40)
                    Text(if (vm.tab == 2) "Пока нет выполненных миссий" else "Свободно! Новых миссий нет",
                        Modifier.padding(14.dp), color = dim)
                }
            } else key(vm.tab) {
                LazyColumn(contentPadding = PaddingValues(vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
                    items(missions, key = { it.id }) { m ->
                        Row(Modifier.fillMaxWidth().clip(edge).background(panel).clickable { vm.open(m.id) }
                            .padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                            val color = if (m.done) mint else Color(m.category.color)
                            Box(Modifier.size(42.dp).background(color.copy(alpha = .14f), edge), contentAlignment = Alignment.Center) {
                                Symbol(if (m.done) R.drawable.ic_check else m.category.icon, tint = color)
                            }
                            Column(Modifier.weight(1f).padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                val late = !m.done && m.due in 1 until System.currentTimeMillis()
                                val time = if (m.done) "Готово" else deadline(m.due, b.zone)
                                Text(time + "   ·   " + b.who(m), color = if (late) pink else color,
                                    fontSize = 13.sp, lineHeight = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(m.title, fontWeight = FontWeight.Bold, fontSize = 17.sp, lineHeight = 22.sp)
                                val extra = listOfNotNull(m.place.takeIf { it.isNotBlank() },
                                    m.items.takeIf { it.isNotEmpty() }?.let { l -> "${l.count { it.optBoolean("done") }}/${l.size} пунктов" })
                                if (extra.isNotEmpty()) Text(extra.joinToString("   ·   "), color = dim,
                                    fontSize = 13.sp, lineHeight = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            Symbol(R.drawable.ic_chevronright, tint = dim, size = 16)
                        }
                    }
                }
            }
        }
        Row(Modifier.padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(onClick = { MapActivity.open(c) }, shape = edge, modifier = Modifier.height(52.dp)) {
                Symbol(R.drawable.ic_map, tint = Color.White)
                Text(" Карта", color = Color.White)
            }
            Box(Modifier.weight(1f)) { Primary("+  Новая миссия", !vm.busy) { vm.open(MissionWidget.NEW) } }
        }
    }
}
