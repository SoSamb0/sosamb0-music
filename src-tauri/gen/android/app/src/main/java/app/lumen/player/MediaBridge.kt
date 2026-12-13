package app.lumen.player

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioMixerAttributes
import android.os.Handler
import android.os.Looper
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.view.KeyEvent
import android.support.v4.media.MediaBrowserCompat
import android.support.v4.media.MediaDescriptionCompat
import android.support.v4.media.MediaMetadataCompat
import org.json.JSONArray
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import java.net.URL
import java.util.Locale
import kotlin.concurrent.thread

/**
 * Android side of playback: the system media session (lock screen, notification shade, headset and
 * Bluetooth buttons, Android Auto), the foreground service that keeps the app alive while music
 * plays, audio focus and "headphones unplugged".
 *
 * The interface owns the queue. It reports what is playing through Rust (`update`, called over JNI),
 * and every button pressed here goes back to it as an action string (`nativeAction`), exactly like
 * the media keys on Windows: "play", "pause", "toggle", "next", "previous", "stop", "seek:<sec>".
 */
object MediaBridge {
  data class Info(
    val title: String,
    val artist: String,
    val album: String,
    val coverUrl: String,
    val duration: Double,
    val position: Double,
    /** "playing", "paused" or "stopped". */
    val state: String,
  )

  private val main = Handler(Looper.getMainLooper())
  private lateinit var app: Context
  private var session: MediaSessionCompat? = null
  private var started = false

  var info: Info? = null
    private set
  var cover: Bitmap? = null
    private set
  private var coverUrl = ""
  private var lastMeta = ""

  /** Called by Rust when the user acts on the system controls. */
  @JvmStatic external fun nativeAction(action: String)

  /** Status bar and gesture bar heights in CSS pixels, for the interface's safe areas. */
  @JvmStatic private external fun nativeInsets(top: Float, bottom: Float)

  fun setInsets(top: Float, bottom: Float) {
    try {
      nativeInsets(top, bottom)
    } catch (_: Throwable) {
    }
  }

  /** Hands Rust a reference to this class so it can call [update] from its own threads. */
  @JvmStatic private external fun nativeInit()

  /** Where media plays now: the headphones' or speaker's name, and its kind. */
  @JvmStatic private external fun nativeRoute(name: String, kind: String)

  /** The phone's volume for the player to apply itself (bit-perfect only, see [watchVolume]). */
  @JvmStatic private external fun nativeSystemGain(gain: Double)

  fun init(context: Context) {
    // The activity can be recreated; the session belongs to the process.
    if (session != null) return
    app = context.applicationContext
    Lang.load(app)
    CarMode.init(app)
    System.loadLibrary("lumen_lib")
    nativeInit()
    val s = MediaSessionCompat(app, "SoSamb0 Music")
    s.setCallback(object : MediaSessionCompat.Callback() {
      override fun onPlay() {
        // The car starting up (Android Auto's "start music automatically") or its play button,
        // with nothing loaded: carry on with the last queue.
        if (!interfaceUp && !CarPlayer.active) CarPlayer.prime()
        send("play")
      }
      override fun onPrepare() {
        if (!interfaceUp) CarPlayer.prime()
      }
      override fun onPause() = send("pause")
      override fun onStop() = send("stop")
      override fun onSkipToNext() = send("next")
      override fun onSkipToPrevious() = send("previous")
      override fun onSeekTo(pos: Long) = send("seek:${pos / 1000.0}")
      // Android Auto: an item picked on the car's screen, or "play … on SoSamb0 Music".
      // Without the interface (the app was never opened since the phone started) the car mode
      // answers instead: see CarMode.
      override fun onPlayFromMediaId(mediaId: String, extras: android.os.Bundle?) {
        if (interfaceUp) send("auto-play:$mediaId") else CarMode.play(mediaId)
      }
      override fun onPlayFromSearch(query: String?, extras: android.os.Bundle?) {
        if (interfaceUp) send("auto-search:${query.orEmpty()}") else CarMode.search(query.orEmpty())
      }

      // Headset and Bluetooth keys. The library's own handling drops separate PLAY and PAUSE
      // keys (Bluetooth headphones send those rather than PLAY_PAUSE), so map them here.
      override fun onMediaButtonEvent(intent: Intent): Boolean {
        @Suppress("DEPRECATION")
        val event = intent.getParcelableExtra<KeyEvent>(Intent.EXTRA_KEY_EVENT)
          ?: return super.onMediaButtonEvent(intent)
        val action = when (event.keyCode) {
          KeyEvent.KEYCODE_MEDIA_PLAY -> "play"
          KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause"
          KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> "toggle"
          KeyEvent.KEYCODE_MEDIA_NEXT -> "next"
          KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "previous"
          KeyEvent.KEYCODE_MEDIA_STOP -> "stop"
          else -> return super.onMediaButtonEvent(intent)
        }
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) send(action)
        return true
      }
    })
    s.setSessionActivity(
      android.app.PendingIntent.getActivity(
        app, 0, Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        android.app.PendingIntent.FLAG_IMMUTABLE,
      )
    )
    session = s
    // Follow headphones and speakers coming and going, so each can keep its own sound settings.
    audio.registerAudioDeviceCallback(object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) = reportRoute()
      override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) = reportRoute()
    }, main)
    reportRoute()
  }

  // ------------------------------------------------------------------ output device

  private var lastRoute = ""

  /** Media goes to the most specific output connected: Bluetooth, then USB, then a cable, then the speaker. */
  private fun currentOutput(): AudioDeviceInfo? {
    val outputs = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    val order = intArrayOf(
      26 /* BLE_HEADSET */, 27 /* BLE_SPEAKER */, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
      AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_ACCESSORY,
      AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_LINE_ANALOG,
      AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
    )
    for (type in order) outputs.firstOrNull { it.type == type }?.let { return it }
    return outputs.firstOrNull()
  }

  /** The interface language changed (`set_language` in i18n.rs). */
  @JvmStatic
  fun setLanguage(lang: String) {
    if (!::app.isInitialized) return
    Lang.save(app, lang)
    main.post {
      lastRoute = ""
      reportRoute()
      PlayerWidget.refresh(app)
    }
  }

  private fun reportRoute() {
    val d = currentOutput()
    val kind = when (d?.type) {
      26, 27, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "bluetooth"
      AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_ACCESSORY -> "usb"
      AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_LINE_ANALOG -> "wired"
      AudioDeviceInfo.TYPE_HDMI -> "hdmi"
      else -> "speaker"
    }
    val product = d?.productName?.toString()?.trim().orEmpty()
    // The built-in speaker and a plain jack report the phone's model as their name.
    val name = when (kind) {
      "speaker" -> tr("Динамик телефона", "Phone speaker")
      "wired" -> tr("Проводные наушники", "Wired headphones")
      else -> product.ifEmpty { if (kind == "usb") tr("USB-аудио", "USB audio") else tr("Bluetooth-наушники", "Bluetooth headphones") }
    }
    val route = "$name\u0000$kind"
    if (route == lastRoute) return
    lastRoute = route
    try {
      nativeRoute(name, kind)
    } catch (_: Throwable) {
    }
  }

  fun token(): MediaSessionCompat.Token? = session?.sessionToken

  /** The player is running and can take commands. */
  fun ready(): Boolean = session != null

  fun send(action: String) {
    if (CarPlayer.active) return CarPlayer.handle(action)
    try {
      nativeAction(action)
    } catch (_: Throwable) {
    }
  }

  /** From Rust (any thread): the current track and state as JSON. */
  @JvmStatic
  fun update(json: String) {
    val o = try { JSONObject(json) } catch (_: Exception) { return }
    val next = Info(
      o.optString("title"), o.optString("artist"), o.optString("album"), o.optString("coverUrl"),
      o.optDouble("duration", 0.0), o.optDouble("position", 0.0), o.optString("state", "stopped"),
    )
    main.post { apply(next) }
  }

  private fun apply(next: Info) {
    val s = session ?: return
    val prev = info
    info = next
    val hasTrack = next.title.isNotEmpty() && next.state != "stopped"

    val meta = "${next.title}\u0000${next.artist}\u0000${next.album}\u0000${next.duration}"
    val metaChanged = meta != lastMeta
    if (metaChanged) {
      lastMeta = meta
      if (next.coverUrl != coverUrl) {
        coverUrl = next.coverUrl
        cover = null
        loadCover(next.coverUrl)
      }
      s.setMetadata(metadata(next))
    }

    val playing = next.state == "playing"
    val actions = PlaybackStateCompat.ACTION_PLAY or PlaybackStateCompat.ACTION_PAUSE or
      PlaybackStateCompat.ACTION_PLAY_PAUSE or PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
      PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or PlaybackStateCompat.ACTION_SEEK_TO or
      PlaybackStateCompat.ACTION_STOP or PlaybackStateCompat.ACTION_PLAY_FROM_MEDIA_ID or
      PlaybackStateCompat.ACTION_PLAY_FROM_SEARCH or PlaybackStateCompat.ACTION_PREPARE
    s.setPlaybackState(
      PlaybackStateCompat.Builder()
        .setActions(actions)
        .setState(
          when {
            !hasTrack -> PlaybackStateCompat.STATE_STOPPED
            playing -> PlaybackStateCompat.STATE_PLAYING
            else -> PlaybackStateCompat.STATE_PAUSED
          },
          (next.position * 1000).toLong(),
          if (playing) 1f else 0f,
          SystemClock.elapsedRealtime(),
        )
        .build()
    )
    s.isActive = hasTrack

    if (playing) gainFocus() else if (!hasTrack) abandonFocus()
    noisy(playing)

    // The service (and its notification) lives while there is a track; it stays in the
    // foreground only while playing, like other music players.
    if (metaChanged || prev?.state != next.state) PlayerWidget.refresh(app)

    if (hasTrack) {
      if (!started || prev?.state != next.state || metaChanged) PlaybackService.refresh(app)
      started = true
    } else if (started) {
      started = false
      PlaybackService.stop(app)
    }
  }

  private fun metadata(i: Info): MediaMetadataCompat =
    MediaMetadataCompat.Builder()
      .putString(MediaMetadataCompat.METADATA_KEY_TITLE, i.title)
      .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, i.artist)
      .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, i.album)
      .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, (i.duration * 1000).toLong())
      .also { b -> cover?.let { b.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, it) } }
      .build()

  private fun loadCover(url: String) {
    if (url.isEmpty()) return
    thread(name = "lumen-cover") {
      val bitmap = try {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 8000
        c.readTimeout = 8000
        c.inputStream.use { BitmapFactory.decodeStream(it) }
      } catch (_: Exception) {
        null
      }
      main.post {
        if (url != coverUrl || bitmap == null) return@post
        cover = bitmap
        info?.let { session?.setMetadata(metadata(it)) }
        PlaybackService.refresh(app)
        PlayerWidget.refresh(app)
      }
    }
  }

  // ------------------------------------------------------------------ audio focus

  private val audio by lazy { app.getSystemService(Context.AUDIO_SERVICE) as AudioManager }
  private var focus: AudioFocusRequest? = null
  /** Paused by a phone call or another player, to be resumed when it ends. */
  private var resumeOnGain = false

  private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
    when (change) {
      AudioManager.AUDIOFOCUS_LOSS -> {
        resumeOnGain = false
        send("pause")
      }
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
        resumeOnGain = info?.state == "playing"
        send("pause")
      }
      AudioManager.AUDIOFOCUS_GAIN -> {
        if (resumeOnGain) send("play")
        resumeOnGain = false
      }
      // Notifications over music: the system lowers our volume by itself.
    }
  }

  private fun gainFocus() {
    if (focus != null) return
    val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
          .build()
      )
      .setOnAudioFocusChangeListener(focusListener, main)
      .build()
    audio.requestAudioFocus(request)
    focus = request
  }

  private fun abandonFocus() {
    focus?.let { audio.abandonAudioFocusRequest(it) }
    focus = null
    resumeOnGain = false
  }

  // ------------------------------------------------------------------ headphones unplugged

  private var noisyRegistered = false
  private val noisyReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) send("pause")
    }
  }

  private fun noisy(listen: Boolean) {
    if (listen == noisyRegistered) return
    if (listen) {
      ContextCompat.registerReceiver(
        app, noisyReceiver, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
        ContextCompat.RECEIVER_NOT_EXPORTED,
      )
    } else {
      app.unregisterReceiver(noisyReceiver)
    }
    noisyRegistered = listen
  }

  // ------------------------------------------------------------------ secrets
  // Small secrets (the server password for the play history), encrypted with an AES key that
  // never leaves the Android Keystore. Only the encrypted bytes are stored, in private preferences.

  private const val SECRET_KEY = "sosamb0-secrets"

  private fun secretKey(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(SECRET_KEY, null) as? SecretKey)?.let { return it }
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    gen.init(
      KeyGenParameterSpec.Builder(SECRET_KEY, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .build()
    )
    return gen.generateKey()
  }

  private fun secrets() = app.getSharedPreferences("secrets", Context.MODE_PRIVATE)

  @JvmStatic
  fun secretSet(name: String, value: String): Boolean = try {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, secretKey())
    val data = cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8))
    secrets().edit().putString(name, Base64.encodeToString(data, Base64.NO_WRAP)).commit()
  } catch (e: Exception) {
    false
  }

  /** Null when there is none, or when it cannot be decrypted (restored from another phone's backup). */
  @JvmStatic
  fun secretGet(name: String): String? = try {
    val data = Base64.decode(secrets().getString(name, null) ?: return null, Base64.NO_WRAP)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, data, 0, 12))
    String(cipher.doFinal(data, 12, data.size - 12), Charsets.UTF_8)
  } catch (e: Exception) {
    null
  }

  @JvmStatic
  fun secretDelete(name: String) {
    secrets().edit().remove(name).commit()
  }

  // ------------------------------------------------------------------ updates

  /**
   * Open a downloaded APK in the system installer. Returns "" when the installer opened,
   * "permission" when Android first needs the user to allow installs from this app (its settings
   * screen is opened), or an error text.
   */
  @JvmStatic
  fun installApk(path: String): String = try {
    if (Build.VERSION.SDK_INT >= 26 && !app.packageManager.canRequestPackageInstalls()) {
      app.startActivity(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${app.packageName}"))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
      "permission"
    } else {
      val uri = FileProvider.getUriForFile(app, "${app.packageName}.fileprovider", File(path))
      app.startActivity(
        Intent(Intent.ACTION_VIEW)
          .setDataAndType(uri, "application/vnd.android.package-archive")
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      )
      ""
    }
  } catch (e: Exception) {
    e.message ?: e.toString()
  }

  // ------------------------------------------------------------------ bit-perfect USB

  private val usbTypes = intArrayOf(
    AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_ACCESSORY,
  )
  private val musicAttributes: AudioAttributes
    get() = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_MEDIA)
      .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
      .build()
  private var bitPerfectDevice: AudioDeviceInfo? = null

  /**
   * Ask Android (14 and newer) to send this app's music to the USB DAC untouched: no mixer, no
   * resampling, no volume. Other apps are silent meanwhile. Returns JSON, either
   * {"deviceId", "name", "rate", "encoding": "i16"|"i24"|"i32"|"f32"} or {"error": "why not"}.
   */
  @JvmStatic
  fun bitPerfectOpen(rate: Int): String {
    fun fail(text: String) = JSONObject().put("error", text).toString()
    if (Build.VERSION.SDK_INT < 34) return fail(tr("нужен Android 14 или новее", "needs Android 14 or newer"))
    val usb = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull { it.type in usbTypes }
      ?: return fail(tr("USB-ЦАП не подключён", "no USB DAC connected"))
    val name = usb.productName?.toString()?.trim().orEmpty().ifEmpty { tr("USB-ЦАП", "USB DAC") }
    val modes = try {
      audio.getSupportedMixerAttributes(usb)
    } catch (e: Exception) {
      emptyList()
    }.filter { it.mixerBehavior == AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT && it.format.channelCount == 2 }
    if (modes.isEmpty()) return fail(tr("«$name» на этом телефоне не работает в режиме bit-perfect", "“$name” can't do bit-perfect on this phone"))
    // Deepest integer format first: a 16 or 24 bit track fits a 32 bit container exactly.
    fun rank(encoding: Int) = when (encoding) {
      AudioFormat.ENCODING_PCM_32BIT -> 4
      AudioFormat.ENCODING_PCM_24BIT_PACKED -> 3
      AudioFormat.ENCODING_PCM_FLOAT -> 2
      AudioFormat.ENCODING_PCM_16BIT -> 1
      else -> 0
    }
    val khz = "%.1f".format(Locale.ROOT, rate / 1000.0).removeSuffix(".0")
    val best = modes.filter { it.format.sampleRate == rate && rank(it.format.encoding) > 0 }
      .maxByOrNull { rank(it.format.encoding) }
      ?: return fail(tr("«$name» не принимает $khz кГц без пересчёта", "“$name” doesn't accept $khz kHz without resampling"))
    val ok = try {
      audio.setPreferredMixerAttributes(musicAttributes, usb, best)
    } catch (e: Exception) {
      false
    }
    if (!ok) return fail(tr("Android не включил bit-perfect для «$name»", "Android didn't turn on bit-perfect for “$name”"))
    bitPerfectDevice = usb
    watchVolume(usb)
    val encoding = when (best.format.encoding) {
      AudioFormat.ENCODING_PCM_32BIT -> "i32"
      AudioFormat.ENCODING_PCM_24BIT_PACKED -> "i24"
      AudioFormat.ENCODING_PCM_FLOAT -> "f32"
      else -> "i16"
    }
    return JSONObject().put("deviceId", usb.id).put("name", name).put("rate", rate).put("encoding", encoding).toString()
  }

  /**
   * The phone's media volume on [device], as the factor Android's mixer would apply: the same
   * steps and curve as without bit-perfect.
   */
  private fun systemGain(device: AudioDeviceInfo): Double {
    val stream = AudioManager.STREAM_MUSIC
    val index = audio.getStreamVolume(stream)
    if (index <= 0 || audio.isStreamMute(stream)) return 0.0
    val db = audio.getStreamVolumeDb(stream, index, device.type).toDouble()
    return if (db.isFinite()) Math.pow(10.0, db / 20.0).coerceIn(0.0, 1.0) else 0.0
  }

  private var volumeReceiver: BroadcastReceiver? = null

  private fun applyVolume(device: AudioDeviceInfo) {
    val gain = systemGain(device)
    android.util.Log.i("Lumen", "bit-perfect volume: %.1f dB".format(Locale.ROOT, 20 * Math.log10(gain)))
    nativeSystemGain(gain)
  }

  /**
   * Bit-perfect leaves the volume to the DAC, and many DACs (USB-C earphones especially) have
   * none: they would play at full scale whatever the buttons say. So the player applies the
   * phone's volume itself, from now and on every change, until [unwatchVolume].
   */
  private fun watchVolume(device: AudioDeviceInfo) {
    applyVolume(device)
    if (volumeReceiver != null) return
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        bitPerfectDevice?.let { applyVolume(it) }
      }
    }
    volumeReceiver = receiver
    val filter = IntentFilter("android.media.VOLUME_CHANGED_ACTION").apply {
      addAction("android.media.STREAM_MUTE_CHANGED_ACTION")
    }
    ContextCompat.registerReceiver(app, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
  }

  private fun unwatchVolume() {
    volumeReceiver?.let { app.unregisterReceiver(it) }
    volumeReceiver = null
    nativeSystemGain(1.0)
  }

  /** Give the DAC back to the system mixer, so other apps are heard again. */
  @JvmStatic
  fun bitPerfectClose() {
    val device = bitPerfectDevice ?: return
    bitPerfectDevice = null
    unwatchVolume()
    if (Build.VERSION.SDK_INT >= 34) {
      try {
        audio.clearPreferredMixerAttributes(musicAttributes, device)
      } catch (e: Exception) {
        // The DAC is gone; nothing to give back.
      }
    }
  }

  // ------------------------------------------------------------------ Android Auto

  /** The interface is running and answers [browse] questions. */
  @Volatile private var interfaceUp = false
  private var nextRequest = 1
  private val waiting = HashMap<Int, (List<MediaBrowserCompat.MediaItem>) -> Unit>()

  /** From Rust: the interface has started (`auto_ready`). */
  @JvmStatic
  fun autoReady() {
    interfaceUp = true
    main.post {
      // The car was playing on its own: the interface carries on from there.
      CarPlayer.handoff()?.let { send("car-handoff:$it") }
      LibraryService.refresh()
    }
  }

  /** A car connected to the library: show the last track there, ready to carry on. */
  fun carConnected() {
    main.post { if (!interfaceUp) CarPlayer.prime() }
  }

  /** The activity (and with it the interface) is gone. */
  fun interfaceGone() {
    interfaceUp = false
  }

  /**
   * The items under [parent]; [done] runs on the main thread. The phone asks the server itself
   * (CarMode): fast, and independent of the interface, whose WebView Android may hold back while
   * the app sits in the background. Only Home comes from the interface when it is up, for the
   * smart mixes and downloads it alone knows, and only if it answers quickly.
   */
  fun browse(parent: String, done: (List<MediaBrowserCompat.MediaItem>) -> Unit) {
    val native = {
      thread(name = "lumen-car-browse") {
        val items = CarMode.children(parent)
        main.post { done(items) }
      }
    }
    main.post {
      if (!interfaceUp || parent != "home") {
        native()
        return@post
      }
      val request = nextRequest++
      waiting[request] = done
      try {
        nativeAction("browse:$request:$parent")
      } catch (_: Throwable) {
      }
      main.postDelayed({ if (waiting.remove(request) != null) native() }, 4_000)
    }
  }

  /** From Rust: the interface's answer to request [request], a JSON array of items (see auto.ts). */
  @JvmStatic
  fun autoItems(request: Int, json: String) {
    val items = try {
      val array = JSONArray(json)
      (0 until array.length()).map { item(array.getJSONObject(it)) }
    } catch (_: Exception) {
      emptyList()
    }
    main.post { waiting.remove(request)?.invoke(items) }
  }

  private fun item(o: JSONObject): MediaBrowserCompat.MediaItem {
    val extras = android.os.Bundle()
    o.optString("group").takeIf { it.isNotEmpty() }?.let {
      extras.putString("android.media.browse.CONTENT_STYLE_GROUP_TITLE_HINT", it)
    }
    if (o.optBoolean("grid")) extras.putInt("android.media.browse.CONTENT_STYLE_SINGLE_ITEM_HINT", 2 /* grid */)
    val description = MediaDescriptionCompat.Builder()
      .setMediaId(o.getString("id"))
      .setTitle(o.optString("title"))
      .setSubtitle(o.optString("subtitle").takeIf { it.isNotEmpty() })
      .setIconUri(o.optString("art").takeIf { it.startsWith("http") }?.let { ArtProvider.uriFor(it) })
      .setExtras(extras)
      .build()
    var flags = 0
    if (o.optBoolean("browsable")) flags = flags or MediaBrowserCompat.MediaItem.FLAG_BROWSABLE
    if (o.optBoolean("playable")) flags = flags or MediaBrowserCompat.MediaItem.FLAG_PLAYABLE
    return MediaBrowserCompat.MediaItem(description, flags)
  }
}
