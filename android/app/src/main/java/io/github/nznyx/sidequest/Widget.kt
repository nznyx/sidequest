package io.github.nznyx.sidequest

import android.app.PendingIntent
import android.app.job.*
import android.appwidget.*
import android.content.*
import android.os.Bundle
import android.widget.RemoteViews
import kotlinx.coroutines.*

data class Category(val name: String, val icon: Int, val color: Int)
val categories = linkedMapOf(
    "other" to Category("Своё", R.drawable.ic_star, 0xFFBB94FF.toInt()),
    "date" to Category("Свидание", R.drawable.ic_heart, 0xFFFF699C.toInt()),
    "walk" to Category("Погулять", R.drawable.ic_trees, 0xFFADE373.toInt()),
    "food" to Category("Поесть", R.drawable.ic_utensils, 0xFFFFD67D.toInt()),
    "coffee" to Category("Кофе", R.drawable.ic_coffee, 0xFFFF7DB2.toInt()),
    "shopping" to Category("Покупки", R.drawable.ic_shoppingbag, 0xFF50E2C7.toInt()),
    "pharmacy" to Category("Аптека", R.drawable.ic_cross, 0xFF70DBFF.toInt()),
    "parcel" to Category("ПВЗ", R.drawable.ic_package, 0xFFFFAF63.toInt()),
    "workout" to Category("Тренировка", R.drawable.ic_dumbbell, 0xFF94CAFF.toInt()),
    "gift" to Category("Подарки", R.drawable.ic_gift, 0xFFFF8E99.toInt())
)
val Mission.category get() = categories[type] ?: categories.getValue("other")

class MissionWidget : AppWidgetProvider() {
    companion object {
        const val OPEN = "mission"
        const val NEW = -1L
        private const val REFRESH = "io.github.nznyx.sidequest.REFRESH"
        private const val JOB = 97

        fun schedule(c: Context) {
            val scheduler = c.getSystemService(JobScheduler::class.java)
            if (scheduler.getPendingJob(JOB) == null)
                scheduler.schedule(JobInfo.Builder(JOB, ComponentName(c, WidgetSync::class.java))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setOverrideDeadline(1000).build())
        }

        fun render(c: Context, board: Board?) {
            val manager = AppWidgetManager.getInstance(c)
            val ids = manager.getAppWidgetIds(ComponentName(c, MissionWidget::class.java))
            fun open(id: Long) = PendingIntent.getActivity(c, if (id == NEW) -1 else id.toInt(),
                Intent(c, MainActivity::class.java).putExtra(OPEN, id)
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            for (id in ids) {
                val options = manager.getAppWidgetOptions(id)
                val height = if (c.resources.configuration.orientation == 2) options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)
                    else options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
                val rows = ((height - 46) / 55).coerceIn(1, 8)
                val tasks = board?.mine.orEmpty()
                val views = RemoteViews(c.packageName, R.layout.widget)
                views.setOnClickPendingIntent(R.id.panel, open(0))
                views.setOnClickPendingIntent(R.id.create, open(NEW))
                views.setOnClickPendingIntent(R.id.reload, PendingIntent.getBroadcast(c, 0,
                    Intent(c, MissionWidget::class.java).setAction(REFRESH), PendingIntent.FLAG_IMMUTABLE))
                views.setTextViewText(R.id.count, if (board == null) "Миссии" else "Миссии  ·  ${tasks.size}")
                views.removeAllViews(R.id.rows)
                val hint = when {
                    board == null -> "Войти в Sidequest"
                    tasks.isEmpty() -> "Нет активных миссий"
                    height - 46 - minOf(rows, tasks.size) * 55 < 28 -> ""
                    else -> {
                        val time = java.time.LocalTime.now().format(java.time.format.DateTimeFormatter.ofPattern("HH:mm"))
                        val more = if (tasks.size > rows) "Ещё ${tasks.size - rows}   ·   " else ""
                        "${more}Обновлено в $time"
                    }
                }
                views.setViewVisibility(R.id.hint, if (hint.isEmpty()) android.view.View.GONE else android.view.View.VISIBLE)
                views.setTextViewText(R.id.hint, hint)
                for (m in tasks.take(rows)) {
                    val row = RemoteViews(c.packageName, R.layout.task)
                    row.setImageViewResource(R.id.symbol, m.category.icon)
                    row.setInt(R.id.symbol, "setColorFilter", m.category.color)
                    row.setTextViewText(R.id.title, m.title)
                    val due = deadline(m.due, board!!.zone)
                    row.setTextViewText(R.id.meta, listOf(due, if (m.together) "Вместе" else m.place)
                        .filter { it.isNotBlank() }.joinToString("  ·  "))
                    if (m.due in 1 until System.currentTimeMillis()) row.setTextColor(R.id.meta, 0xFFFF86A4.toInt())
                    row.setOnClickPendingIntent(R.id.row, open(m.id))
                    views.addView(R.id.rows, row)
                }
                manager.updateAppWidget(id, views)
            }
        }
    }

    override fun onReceive(c: Context, intent: Intent) {
        if (intent.action == REFRESH) schedule(c) else super.onReceive(c, intent)
    }
    override fun onUpdate(c: Context, manager: AppWidgetManager, ids: IntArray) = schedule(c)
    override fun onAppWidgetOptionsChanged(c: Context, manager: AppWidgetManager, id: Int, options: Bundle) = schedule(c)
}

class WidgetSync : JobService() {
    private var active: Job? = null
    override fun onStartJob(params: JobParameters): Boolean {
        active = CoroutineScope(Dispatchers.Main).launch {
            withContext(Dispatchers.IO) {
                runCatching { Api.sync(applicationContext) }
            }
            jobFinished(params, false)
        }
        return true
    }
    override fun onStopJob(params: JobParameters): Boolean {
        active?.cancel()
        return true
    }
}
