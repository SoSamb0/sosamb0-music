package app.lumen.player

import android.os.Bundle
import android.os.Process
import android.support.v4.media.MediaBrowserCompat.MediaItem
import androidx.media.MediaBrowserServiceCompat

/**
 * Android Auto (and Android Automotive) browse the library through this service. The tree itself
 * comes from the interface (`src/lib/auto.ts`) through [MediaBridge.browse]; picking an item goes to
 * the media session's play-from-id / play-from-search callbacks.
 */
class LibraryService : MediaBrowserServiceCompat() {
  companion object {
    /** Who may read the library: the car apps and Google's assistant, besides the system and us. */
    private val allowed = setOf(
      "com.google.android.projection.gearhead",
      "com.android.car.media",
      "com.google.android.carassistant",
      "com.google.android.googlequicksearchbox",
    )

    @Volatile var instance: LibraryService? = null
      private set

    /** The interface came up: the car should ask again. */
    fun refresh() {
      instance?.notifyChildrenChanged("root")
    }
  }

  override fun onCreate() {
    super.onCreate()
    MediaBridge.init(this)
    sessionToken = MediaBridge.token()
    instance = this
  }

  override fun onDestroy() {
    instance = null
    super.onDestroy()
  }

  override fun onGetRoot(clientPackageName: String, clientUid: Int, rootHints: Bundle?): BrowserRoot? {
    val trusted = clientUid == Process.SYSTEM_UID || clientUid == Process.myUid() || clientPackageName in allowed
    if (!trusted) return null
    if (clientPackageName == "com.google.android.projection.gearhead" || clientPackageName == "com.android.car.media") {
      MediaBridge.carConnected()
    }
    val extras = Bundle().apply {
      putBoolean("android.media.browse.SEARCH_SUPPORTED", true)
      putBoolean("android.media.browse.CONTENT_STYLE_SUPPORTED", true)
      putInt("android.media.browse.CONTENT_STYLE_BROWSABLE_HINT", 1 /* list */)
      putInt("android.media.browse.CONTENT_STYLE_PLAYABLE_HINT", 1 /* list */)
    }
    return BrowserRoot("root", extras)
  }

  override fun onLoadChildren(parentId: String, result: Result<MutableList<MediaItem>>) {
    result.detach()
    MediaBridge.browse(parentId) { result.sendResult(it.toMutableList()) }
  }

  override fun onSearch(query: String, extras: Bundle?, result: Result<MutableList<MediaItem>>) {
    result.detach()
    MediaBridge.browse("search:$query") { result.sendResult(it.toMutableList()) }
  }
}
