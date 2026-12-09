package app.lumen.player

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileNotFoundException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Covers for Android Auto. The car loads pictures only through content:// addresses, so each cover
 * the interface names gets a random one here; opening it downloads the picture once into the cache.
 * Only covers handed out this way can be opened: nothing else can make the app fetch an address.
 */
class ArtProvider : ContentProvider() {
  companion object {
    private const val AUTHORITY = "app.lumen.player.art"
    private val byToken = ConcurrentHashMap<String, String>()
    private val byUrl = ConcurrentHashMap<String, String>()

    fun uriFor(url: String): Uri {
      val token = byUrl.getOrPut(url) { UUID.randomUUID().toString().also { byToken[it] = url } }
      return Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(token).build()
    }
  }

  private val dir: File by lazy { File(context!!.cacheDir, "auto-art").apply { mkdirs() } }

  override fun onCreate(): Boolean {
    // Old covers go after a week; the car asks for the ones it needs again.
    Thread {
      val old = System.currentTimeMillis() - 7L * 86_400_000
      dir.listFiles()?.filter { it.lastModified() < old }?.forEach { it.delete() }
    }.start()
    return true
  }

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    val url = uri.lastPathSegment?.let { byToken[it] } ?: throw FileNotFoundException(uri.toString())
    val name = MessageDigest.getInstance("SHA-1").digest(url.toByteArray()).joinToString("") { "%02x".format(it) }
    val file = File(dir, name)
    if (!file.exists()) {
      val part = File(dir, "$name.part")
      try {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 8000
        c.readTimeout = 15000
        try {
          if (c.responseCode !in 200..299) throw FileNotFoundException("HTTP ${c.responseCode}")
          c.inputStream.use { input -> part.outputStream().use { input.copyTo(it) } }
        } finally {
          c.disconnect()
        }
        part.renameTo(file)
      } catch (e: Exception) {
        part.delete()
        throw FileNotFoundException(e.message ?: "cover")
      }
    }
    return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
  }

  override fun getType(uri: Uri): String = "image/*"
  override fun query(uri: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?): Cursor? = null
  override fun insert(uri: Uri, values: ContentValues?): Uri? = null
  override fun delete(uri: Uri, s: String?, a: Array<String>?): Int = 0
  override fun update(uri: Uri, v: ContentValues?, s: String?, a: Array<String>?): Int = 0
}
