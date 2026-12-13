package app.lumen.player

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.support.v4.media.MediaBrowserCompat.MediaItem
import android.support.v4.media.MediaDescriptionCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlin.concurrent.thread

/**
 * Android Auto without the interface. Normally the car's library and playback go through the
 * interface (`src/lib/auto.ts`), but after the phone restarts, or once Android has closed the app,
 * nothing has opened it: the car starts only [LibraryService]. Then this answers the car itself,
 * talking to Navidrome with the server the interface saved (`car-server` in the Keystore), and
 * plays with Android's own player. Opening the app hands the queue over to the interface
 * ([handoff]), which carries on where the car left off.
 *
 * Item ids are those of `auto.ts`, so the car's lists look the same whichever side answers.
 */
object CarMode {
  private const val CLIENT = "SoSamb0-Music"
  private const val MAX = 400

  /** A playlist AudioMuse wrote to the server itself (same rule as `isAudioMusePlaylist` in pick.ts). */
  private fun isAudioMusePlaylist(name: String): Boolean {
    val n = name.trim().lowercase()
    return n.endsWith("_automatic") || n == "sonic fingerprint by audiomuse-ai"
  }

  data class Server(
    val id: String, val url: String, val user: String, val token: String, val salt: String,
    val wifiKbps: Int, val mobileKbps: Int,
  )

  private lateinit var app: Context

  fun init(context: Context) {
    app = context.applicationContext
  }

  /** The server the interface last connected to, null if it never has (or logged out). */
  fun server(): Server? {
    val o = try { JSONObject(MediaBridge.secretGet("car-server") ?: return null) } catch (_: Exception) { return null }
    if (o.optString("url").isEmpty()) return null
    return Server(
      o.optString("id"), o.optString("url").trimEnd('/'), o.optString("username"), o.optString("token"),
      o.optString("salt"), o.optInt("wifiKbps"), o.optInt("mobileKbps"),
    )
  }

  // ------------------------------------------------------------------ Subsonic

  private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

  fun url(s: Server, endpoint: String, params: List<Pair<String, String>> = emptyList()): String {
    val q = (listOf("u" to s.user, "t" to s.token, "s" to s.salt, "v" to "1.16.1", "c" to CLIENT, "f" to "json") + params)
      .joinToString("&") { (k, v) -> "$k=${enc(v)}" }
    return "${s.url}/rest/$endpoint?$q"
  }

  /** The "subsonic-response" object; throws when the server is unreachable or refuses. */
  private fun call(s: Server, endpoint: String, vararg params: Pair<String, String>): JSONObject {
    val c = URL(url(s, endpoint, params.toList())).openConnection() as HttpURLConnection
    c.connectTimeout = 8000
    c.readTimeout = 15000
    try {
      val body = c.inputStream.bufferedReader().use { it.readText() }
      val r = JSONObject(body).getJSONObject("subsonic-response")
      if (r.optString("status") != "ok") throw IllegalStateException(r.optJSONObject("error")?.optString("message") ?: "error")
      return r
    } finally {
      c.disconnect()
    }
  }

  private fun JSONObject?.list(key: String): List<JSONObject> {
    val v = this?.opt(key) ?: return emptyList()
    return when (v) {
      is JSONArray -> (0 until v.length()).mapNotNull { v.optJSONObject(it) }
      is JSONObject -> listOf(v)
      else -> emptyList()
    }
  }

  private fun cover(s: Server, id: String?): Uri? =
    id?.takeIf { it.isNotEmpty() }?.let { ArtProvider.uriFor(url(s, "getCoverArt", listOf("id" to it, "size" to "300"))) }

  /** The tracks of a playable container ("pl:<id>", "al:<id>", "mix:random", "mix:fav", "q:<words>"). */
  fun songsOf(s: Server, container: String): List<JSONObject> {
    val kind = container.substringBefore(':')
    val id = container.substringAfter(':', "")
    return when (kind) {
      "pl" -> call(s, "getPlaylist", "id" to id).optJSONObject("playlist").list("entry")
      "al" -> call(s, "getAlbum", "id" to id).optJSONObject("album").list("song")
      "mix" -> if (id == "fav") call(s, "getStarred2").optJSONObject("starred2").list("song")
        else call(s, "getRandomSongs", "size" to "100").optJSONObject("randomSongs").list("song")
      "q" -> call(s, "search3", "query" to id, "songCount" to "50", "albumCount" to "0", "artistCount" to "0")
        .optJSONObject("searchResult3").list("song")
      "am" -> similarBySound(s)
      else -> emptyList()
    }
  }

  /**
   * Tracks that sound like the one playing, from AudioMuse through Navidrome (the OpenSubsonic
   * sonicSimilarity extension: only AudioMuse's plugin answers it, never tags). Each is marked
   * `via`, so the interface keeps the "picked by AudioMuse" label after the handoff.
   */
  private fun similarBySound(s: Server): List<JSONObject> {
    val seed = CarPlayer.current() ?: return emptyList()
    return call(s, "getSonicSimilarTracks", "id" to seed.optString("id"), "count" to "50").list("sonicMatch")
      .mapNotNull { it.optJSONObject("entry") }
      .filter { it.optString("id") != seed.optString("id") }
      .onEach { it.put("via", "audiomuse") }
  }

  private fun albums(s: Server, type: String, size: Int): List<JSONObject> = try {
    call(s, "getAlbumList2", "type" to type, "size" to size.toString()).optJSONObject("albumList2").list("album")
  } catch (_: Exception) {
    emptyList()
  }

  // ------------------------------------------------------------------ the car's lists

  private fun item(
    id: String, title: String, subtitle: String? = null, art: Uri? = null,
    browsable: Boolean = false, playable: Boolean = false, group: String? = null, grid: Boolean = false,
  ): MediaItem {
    val extras = Bundle()
    group?.let { extras.putString("android.media.browse.CONTENT_STYLE_GROUP_TITLE_HINT", it) }
    if (grid) extras.putInt("android.media.browse.CONTENT_STYLE_SINGLE_ITEM_HINT", 2)
    val d = MediaDescriptionCompat.Builder().setMediaId(id).setTitle(title)
      .setSubtitle(subtitle?.takeIf { it.isNotEmpty() }).setIconUri(art).setExtras(extras).build()
    var flags = 0
    if (browsable) flags = flags or MediaItem.FLAG_BROWSABLE
    if (playable) flags = flags or MediaItem.FLAG_PLAYABLE
    return MediaItem(d, flags)
  }

  private fun albumItem(s: Server, a: JSONObject, group: String? = null) =
    item("al:${a.optString("id")}", a.optString("name"), a.optString("artist"), cover(s, a.optString("coverArt")), browsable = true, group = group, grid = true)

  private fun songItem(s: Server, container: String, song: JSONObject, group: String? = null) = item(
    "$container|${song.optString("id")}", song.optString("title"),
    listOf(song.optString("artist"), song.optString("album")).filter { it.isNotEmpty() }.joinToString(" — "),
    cover(s, song.optString("coverArt")), playable = true, group = group,
  )

  /** The items under [parent]. Runs on a background thread. */
  fun children(parent: String): List<MediaItem> {
    val s = server() ?: return listOf(item("none", tr("Откройте SoSamb0 Music на телефоне и войдите", "Open SoSamb0 Music on your phone and sign in")))
    return try {
      childrenOf(s, parent)
    } catch (_: Exception) {
      listOf(item("none", tr("Сервер недоступен", "Server unavailable"), tr("Проверьте интернет на телефоне", "Check the phone's internet connection")))
    }
  }

  private fun childrenOf(s: Server, parent: String): List<MediaItem> {
    val mixes = tr("Миксы", "Mixes")
    val recentTitle = tr("Недавно слушали", "Recently played")
    when (parent) {
      "root" -> return listOf(
        item("home", tr("Главная", "Home"), browsable = true),
        item("playlists", tr("Плейлисты", "Playlists"), browsable = true),
        item("albums", tr("Альбомы", "Albums"), browsable = true),
        item("artists", tr("Артисты", "Artists"), browsable = true),
      )
      "home" -> return listOfNotNull(
        CarPlayer.current()?.let {
          item("am:similar", tr("Похоже на «${it.optString("title")}»", "Like “${it.optString("title")}”"), tr("По звучанию", "By sound"),
            cover(s, it.optString("coverArt")), playable = true, group = "AudioMuse")
        },
        item("mix:random", tr("Случайный микс", "Random mix"), tr("100 треков из библиотеки", "100 tracks from the library"), playable = true, group = mixes),
        item("mix:fav", tr("Избранное", "Favourites"), playable = true, group = mixes),
      ) + albums(s, "recent", 12).map { albumItem(s, it, recentTitle) }
      "playlists" -> return call(s, "getPlaylists").optJSONObject("playlists").list("playlist")
        .filter { !isAudioMusePlaylist(it.optString("name")) }.map {
        val n = it.optInt("songCount", -1)
        item("pl:${it.optString("id")}", it.optString("name"), if (n >= 0) tr("Треков: $n", "Tracks: $n") else null, cover(s, it.optString("coverArt")), browsable = true)
      }
      "albums" -> return albums(s, "recent", 20).map { albumItem(s, it, recentTitle) } +
        albums(s, "frequent", 20).map { albumItem(s, it, tr("Часто слушаете", "Most played")) } +
        albums(s, "newest", 20).map { albumItem(s, it, tr("Новые в библиотеке", "Recently added")) }
      "artists" -> return call(s, "getArtists").optJSONObject("artists").list("index")
        .flatMap { it.list("artist") }.take(MAX)
        .map { item("ar:${it.optString("id")}", it.optString("name"), art = cover(s, it.optString("coverArt")), browsable = true) }
    }
    if (parent.startsWith("ar:")) return call(s, "getArtist", "id" to parent.removePrefix("ar:")).optJSONObject("artist").list("album").map { albumItem(s, it) }
    if (parent.startsWith("search:")) {
      val q = parent.removePrefix("search:")
      val found = call(s, "search3", "query" to q, "songCount" to "30", "albumCount" to "20", "artistCount" to "0").optJSONObject("searchResult3")
      return found.list("song").map { songItem(s, "q:$q", it, tr("Треки", "Tracks")) } +
        found.list("album").map { albumItem(s, it, tr("Альбомы", "Albums")) }
    }
    if (parent.startsWith("pl:") || parent.startsWith("al:")) {
      val songs = songsOf(s, parent).take(MAX)
      val shuffle = if (songs.size > 1) listOf(item("$parent|*", tr("Перемешать", "Shuffle"), playable = true)) else emptyList()
      return shuffle + songs.map { songItem(s, parent, it) }
    }
    return emptyList()
  }

  // ------------------------------------------------------------------ the car's commands

  /** An item picked on the car's screen: "<container>" or "<container>|<song id or *>". */
  fun play(mediaId: String) = thread(name = "lumen-car") {
    val s = server() ?: return@thread
    val container = mediaId.substringBefore('|')
    val pick = mediaId.substringAfter('|', "")
    val songs = try { songsOf(s, container) } catch (_: Exception) { emptyList() }
    if (songs.isEmpty()) return@thread
    val shuffled = pick == "*" || container == "mix:random"
    val ordered = if (shuffled) songs.shuffled() else songs
    val start = if (shuffled) 0 else ordered.indexOfFirst { it.optString("id") == pick }.coerceAtLeast(0)
    CarPlayer.start(s, ordered, start)
  }

  /** "Play … on SoSamb0 Music": an artist's top tracks, an album or the matching tracks. */
  fun search(words: String) = thread(name = "lumen-car") {
    val s = server() ?: return@thread
    val q = words.trim()
    if (q.isEmpty()) {
      play("mix:random")
      return@thread
    }
    try {
      val found = call(s, "search3", "query" to q, "songCount" to "50", "albumCount" to "10", "artistCount" to "5").optJSONObject("searchResult3")
      val same = { o: JSONObject -> o.optString("name").trim().equals(q, ignoreCase = true) }
      found.list("artist").firstOrNull(same)?.let { artist ->
        val top = call(s, "getTopSongs", "artist" to artist.optString("name"), "count" to "50").optJSONObject("topSongs").list("song")
        if (top.isNotEmpty()) return@thread CarPlayer.start(s, top, 0)
      }
      val album = found.list("album").firstOrNull(same) ?: found.list("album").takeIf { found.list("song").isEmpty() }?.firstOrNull()
      if (album != null) {
        play("al:${album.optString("id")}")
        return@thread
      }
      val songs = found.list("song")
      if (songs.isNotEmpty()) CarPlayer.start(s, songs, 0)
    } catch (_: Exception) {
    }
  }

  // ------------------------------------------------------------------ files on the phone

  private fun sanitize(s: String) = s.map { if (it.isLetterOrDigit() && it.code < 128 || it == '-' || it == '_') it else '_' }.joinToString("")

  /** A download or a fully cached copy of the original file, if the phone has one. */
  fun localFile(s: Server, song: JSONObject): File? {
    val suffix = song.optString("suffix").ifEmpty { "bin" }
    val name = "${sanitize("${s.id}_${song.optString("id")}")}.${sanitize(suffix)}"
    return listOf(File(app.dataDir, "offline"), File(app.cacheDir, "stream"))
      .map { File(it, name) }.firstOrNull { it.isFile && it.length() > 0 }
  }

  fun onMobileData(): Boolean = try {
    val cm = app.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    cm.getNetworkCapabilities(cm.activeNetwork)?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ?: false
  } catch (_: Exception) {
    // Can't tell: assume mobile data, the cheaper guess in a car.
    true
  }

  /** Where to play [song] from: a file on the phone, or the server (smaller MP3 when the settings say so). */
  fun source(s: Server, song: JSONObject): String {
    localFile(s, song)?.let { return it.absolutePath }
    var kbps = if (onMobileData()) s.mobileKbps else s.wifiKbps
    val bitRate = song.optInt("bitRate", 0)
    if (kbps > 0 && bitRate in 1..kbps) kbps = 0
    val id = "id" to song.optString("id")
    return if (kbps > 0) url(s, "stream", listOf(id, "format" to "mp3", "maxBitRate" to kbps.toString()))
    else url(s, "stream", listOf(id, "format" to "raw"))
  }

  /** The last queue and position, kept by the interface and by [CarPlayer] for the next drive. */
  fun queueFile() = File(app.dataDir, "car-queue.json")

  fun scrobble(s: Server, id: String, submission: Boolean) = thread(name = "lumen-scrobble") {
    try {
      call(s, "scrobble", "id" to id, "submission" to submission.toString(), "time" to System.currentTimeMillis().toString())
    } catch (_: Exception) {
    }
  }
}

/**
 * The car's player while the interface is closed: Android's MediaPlayer, one track at a time,
 * with the next one prepared in advance so albums play without gaps. Reports to [MediaBridge]
 * like the interface does, so the car, lock screen and notification look the same.
 */
object CarPlayer {
  private val main = Handler(Looper.getMainLooper())
  private var server: CarMode.Server? = null
  private var queue: List<JSONObject> = emptyList()
  private var index = 0
  private var player: MediaPlayer? = null
  private var next: MediaPlayer? = null
  private var nextIndex = -1
  private var prepared = false
  private var playWhenReady = true
  private var startAt = 0
  private var scrobbled = false
  private var ticks = 0
  /** Bumped on every track change, so late callbacks from an old player are ignored. */
  private var generation = 0

  /** The track the car mode is on, null when it has no queue. */
  fun current(): JSONObject? = if (active) queue.getOrNull(index) else null

  /** The car mode has a queue: buttons and the media session belong to it. */
  @Volatile var active = false
    private set

  private val attributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()

  fun start(s: CarMode.Server, songs: List<JSONObject>, at: Int) {
    main.post {
      server = s
      queue = songs
      active = true
      load(at.coerceIn(0, songs.size - 1), play = true, fromMs = 0)
    }
  }

  /**
   * The car connected, or asked to play, while nothing is loaded: bring back the last queue,
   * paused at the saved second, so the car shows it with a play button and "play" carries on.
   * Main thread. False when there is nothing to resume.
   */
  fun prime(): Boolean {
    if (active) return true
    val s = CarMode.server() ?: return false
    val o = try { JSONObject(CarMode.queueFile().readText()) } catch (_: Exception) { return false }
    if (o.optString("server") != s.id) return false
    val songs = o.optJSONArray("songs")?.let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it) } }.orEmpty()
    if (songs.isEmpty()) return false
    server = s
    queue = songs
    index = o.optInt("index").coerceIn(0, songs.size - 1)
    startAt = (o.optDouble("position", 0.0) * 1000).toInt().coerceAtLeast(0)
    prepared = false
    playWhenReady = false
    active = true
    Log.i("CarPlayer", "resumable: track ${index + 1} of ${songs.size} at ${startAt / 1000}s")
    report()
    return true
  }

  /** Remember where we are for the next drive (same file the interface writes). */
  private fun save() {
    val s = server ?: return
    if (!active || queue.isEmpty()) return
    val from = (index - 50).coerceAtLeast(0)
    val json = JSONObject()
      .put("server", s.id)
      .put("songs", JSONArray(queue.subList(from, minOf(queue.size, from + 300))))
      .put("index", index - from)
      .put("position", positionMs() / 1000.0)
      .toString()
    thread(name = "lumen-car-save") {
      try {
        val file = CarMode.queueFile()
        val part = File(file.path + ".part")
        part.writeText(json)
        part.renameTo(file)
      } catch (_: Exception) {
      }
    }
  }

  private fun newPlayer(song: JSONObject): MediaPlayer {
    val s = server!!
    return MediaPlayer().apply {
      setAudioAttributes(attributes)
      setDataSource(CarMode.source(s, song))
    }
  }

  private fun load(i: Int, play: Boolean, fromMs: Int) {
    releasePlayers()
    val gen = ++generation
    index = i
    prepared = false
    playWhenReady = play
    startAt = fromMs
    scrobbled = false
    val song = queue[i]
    report()
    save()
    val p = try { newPlayer(song) } catch (e: Exception) {
      Log.w("CarPlayer", "can't open ${song.optString("id")}: $e")
      return skipBroken(gen)
    }
    player = p
    p.setOnPreparedListener {
      if (gen != generation) return@setOnPreparedListener
      prepared = true
      if (startAt > 0) p.seekTo(startAt)
      if (playWhenReady) p.start()
      report()
      server?.let { CarMode.scrobble(it, song.optString("id"), false) }
      prepareNext(gen)
      tick(gen)
    }
    p.setOnCompletionListener { if (gen == generation) advance() }
    p.setOnErrorListener { _, what, extra ->
      Log.w("CarPlayer", "playback error $what/$extra on ${song.optString("id")}")
      if (gen == generation) skipBroken(gen)
      true
    }
    p.prepareAsync()
  }

  /** Get the next track ready and chain it, so the switch has no gap. */
  private fun prepareNext(gen: Int) {
    val i = index + 1
    if (i >= queue.size) return
    val n = try { newPlayer(queue[i]) } catch (_: Exception) { return }
    n.setOnPreparedListener {
      if (gen != generation) return@setOnPreparedListener
      next = n
      nextIndex = i
      try { player?.setNextMediaPlayer(n) } catch (_: Exception) {}
    }
    n.setOnErrorListener { _, _, _ -> true }
    n.prepareAsync()
  }

  /** The current track ended: carry on with the chained one, or stop at the end of the queue. */
  private fun advance() {
    val n = next
    if (n != null && nextIndex == index + 1) {
      next = null
      val old = player
      player = n
      old?.release()
      val gen = ++generation
      index = nextIndex
      prepared = true
      scrobbled = false
      n.setOnCompletionListener { if (gen == generation) advance() }
      n.setOnErrorListener { _, _, _ -> if (gen == generation) skipBroken(gen); true }
      report()
      save()
      server?.let { CarMode.scrobble(it, queue[index].optString("id"), false) }
      prepareNext(gen)
      tick(gen)
    } else if (index + 1 < queue.size) {
      load(index + 1, play = true, fromMs = 0)
    } else {
      stop()
    }
  }

  private fun skipBroken(gen: Int) {
    if (gen != generation) return
    if (index + 1 < queue.size) main.postDelayed({ if (gen == generation) load(index + 1, play = true, fromMs = 0) }, 500)
    else stop()
  }

  /** Once a second while playing: count the play once half the track (or 4 minutes) has passed. */
  private fun tick(gen: Int) {
    main.postDelayed({
      if (gen != generation) return@postDelayed
      val p = player ?: return@postDelayed
      if (++ticks % 30 == 0 && prepared && p.isPlaying) save()
      if (!scrobbled && prepared && p.isPlaying) {
        val pos = p.currentPosition
        val dur = p.duration.takeIf { it > 0 } ?: (queue[index].optInt("duration") * 1000)
        if (dur > 30_000 && (pos >= dur / 2 || pos >= 240_000)) {
          scrobbled = true
          server?.let { CarMode.scrobble(it, queue[index].optString("id"), true) }
        }
      }
      tick(gen)
    }, 1000)
  }

  private fun positionMs(): Int = player?.takeIf { prepared }?.currentPosition ?: startAt

  private fun state(): String = when {
    !active -> "stopped"
    player?.isPlaying == true || (!prepared && playWhenReady) -> "playing"
    else -> "paused"
  }

  /** Tell the media session (car, lock screen, notification) what is playing. */
  private fun report() {
    val s = server ?: return
    val song = queue.getOrNull(index)
    val o = JSONObject()
    if (song != null && active) {
      o.put("title", song.optString("title"))
      o.put("artist", song.optString("artist"))
      o.put("album", song.optString("album"))
      o.put("coverUrl", song.optString("coverArt").takeIf { it.isNotEmpty() }?.let { CarMode.url(s, "getCoverArt", listOf("id" to it, "size" to "600")) } ?: "")
      val dur = player?.takeIf { prepared }?.duration?.takeIf { it > 0 }?.div(1000.0) ?: song.optDouble("duration", 0.0)
      o.put("duration", dur)
      o.put("position", positionMs() / 1000.0)
    }
    o.put("state", state())
    MediaBridge.update(o.toString())
  }

  /** A button on the car, lock screen, notification or headset (same strings as the interface's). */
  fun handle(action: String) {
    main.post { act(action) }
  }

  private fun act(action: String) {
    Log.i("CarPlayer", "action $action")
    if (!active) return
    val p = player
    when {
      action == "play" -> resume()
      action == "pause" -> pause()
      action == "toggle" -> if (state() == "playing") pause() else resume()
      action == "next" -> if (index + 1 < queue.size) load(index + 1, play = true, fromMs = 0)
      action == "previous" -> if (positionMs() > 3000 || index == 0) seekTo(0) else load(index - 1, play = true, fromMs = 0)
      action == "stop" -> stop()
      action.startsWith("seek:") -> action.removePrefix("seek:").toDoubleOrNull()?.let { seekTo((it * 1000).toInt()) }
    }
    report()
  }

  private fun resume() {
    // Brought back by prime: nothing is loaded yet.
    if (player == null) return load(index, play = true, fromMs = startAt)
    playWhenReady = true
    if (prepared) player?.start()
  }

  private fun pause() {
    playWhenReady = false
    if (prepared) player?.pause()
    save()
  }

  private fun seekTo(ms: Int) {
    if (prepared) player?.seekTo(ms) else startAt = ms
  }

  private fun releasePlayers() {
    player?.release()
    player = null
    next?.release()
    next = null
    nextIndex = -1
  }

  fun stop() {
    Log.i("CarPlayer", "stop")
    generation++
    releasePlayers()
    active = false
    report()
    queue = emptyList()
  }

  /**
   * The interface came up: stop here and return what it should carry on with, as JSON
   * `{songs, index, position, playing}`; null when the car mode is not playing anything.
   */
  fun handoff(): String? {
    if (!active) return null
    val state = JSONObject()
      .put("songs", JSONArray(queue))
      .put("index", index)
      .put("position", positionMs() / 1000.0)
      .put("playing", state() == "playing")
    generation++
    releasePlayers()
    active = false
    queue = emptyList()
    return state.toString()
  }
}
