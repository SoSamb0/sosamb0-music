package app.lumen.player

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.widget.RemoteViews

/**
 * Home screen widget: cover, title, artist and previous / play-pause / next. What it shows comes
 * from [MediaBridge] (the same data as the notification); its buttons go back through it. When the
 * app is not running, any tap just opens it.
 */
class PlayerWidget : AppWidgetProvider() {
  companion object {
    private const val ACTION = "app.lumen.player.WIDGET"
    private const val EXTRA = "action"

    /** Redraw every placed widget with the current track. */
    fun refresh(context: Context) {
      val manager = AppWidgetManager.getInstance(context)
      val ids = manager.getAppWidgetIds(ComponentName(context, PlayerWidget::class.java))
      if (ids.isEmpty()) return
      manager.updateAppWidget(ids, views(context))
    }

    private fun open(context: Context): PendingIntent =
      PendingIntent.getActivity(
        context, 20, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE,
      )

    private fun button(context: Context, action: String, code: Int): PendingIntent {
      // Without a running player there is nothing to control: open the app instead.
      if (!MediaBridge.ready()) return open(context)
      val intent = Intent(context, PlayerWidget::class.java).setAction(ACTION).putExtra(EXTRA, action)
      return PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun views(context: Context): RemoteViews {
      Lang.load(context)
      val v = RemoteViews(context.packageName, R.layout.widget_player)
      val info = MediaBridge.info?.takeIf { it.title.isNotEmpty() && it.state != "stopped" }
      val playing = info?.state == "playing"
      v.setTextViewText(R.id.widget_title, info?.title ?: "SoSamb0 Music")
      v.setTextViewText(R.id.widget_artist, info?.artist ?: tr("Ничего не играет", "Nothing playing"))
      val cover = MediaBridge.cover?.let { small(it) }
      if (info != null && cover != null) v.setImageViewBitmap(R.id.widget_cover, cover)
      else v.setImageViewResource(R.id.widget_cover, R.mipmap.ic_launcher)
      v.setImageViewResource(R.id.widget_play, if (playing) R.drawable.ic_pause else R.drawable.ic_play)
      v.setContentDescription(R.id.widget_play, if (playing) tr("Пауза", "Pause") else tr("Играть", "Play"))
      v.setOnClickPendingIntent(R.id.widget_prev, button(context, "previous", 21))
      v.setOnClickPendingIntent(R.id.widget_play, button(context, if (playing) "pause" else "play", 22))
      v.setOnClickPendingIntent(R.id.widget_next, button(context, "next", 23))
      v.setOnClickPendingIntent(R.id.widget_cover, open(context))
      v.setOnClickPendingIntent(R.id.widget_text, open(context))
      return v
    }

    /** Widgets travel between processes; keep the bitmap small. */
    private fun small(b: Bitmap): Bitmap {
      val max = 256
      if (b.width <= max && b.height <= max) return b
      val scale = max.toFloat() / maxOf(b.width, b.height)
      return Bitmap.createScaledBitmap(b, (b.width * scale).toInt(), (b.height * scale).toInt(), true)
    }
  }

  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    manager.updateAppWidget(ids, views(context))
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == ACTION) {
      intent.getStringExtra(EXTRA)?.let { MediaBridge.send(it) }
      return
    }
    super.onReceive(context, intent)
  }
}
