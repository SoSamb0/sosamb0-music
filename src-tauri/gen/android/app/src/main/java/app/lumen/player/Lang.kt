package app.lumen.player

import android.content.Context

/**
 * The interface language for texts Android shows for the app: notification, widget, Android Auto,
 * audio device names. The interface reports it (`set_language` in i18n.rs); it is kept so the
 * widget and notification use it before the interface starts. Russian until reported.
 */
object Lang {
  private const val PREFS = "lumen.lang"

  @Volatile
  var english = false
    private set

  fun load(context: Context) {
    english = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("lang", "ru") == "en"
  }

  fun save(context: Context, lang: String) {
    english = lang == "en"
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("lang", lang).apply()
  }
}

/** The text in the current language. */
fun tr(ru: String, en: String) = if (Lang.english) en else ru
