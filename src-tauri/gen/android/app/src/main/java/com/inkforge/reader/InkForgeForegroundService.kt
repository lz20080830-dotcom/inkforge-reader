package com.inkforge.reader

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import java.util.concurrent.ConcurrentHashMap

class InkForgeForegroundService : Service() {

  data class TaskEntry(
    val kind: String,
    val title: String,
    val subtitle: String,
    val progress: Int,
    val max: Int
  )

  companion object {
    private const val CHANNEL_ID = "inkforge_bg_tasks_v1"
    private const val NOTIF_ID = 10421
    private const val ACTION_SYNC = "com.inkforge.reader.action.SYNC_BG"
    private const val ACTION_MEDIA_TOGGLE = "com.inkforge.reader.action.MEDIA_TOGGLE"
    private const val ACTION_MEDIA_NEXT = "com.inkforge.reader.action.MEDIA_NEXT"
    private const val ACTION_MEDIA_STOP = "com.inkforge.reader.action.MEDIA_STOP"

    private val activeTasks = ConcurrentHashMap<String, TaskEntry>()

    @Volatile
    var mediaPlaying: Boolean = false

    @Volatile
    var mediaTitle: String = "墨铸听书"

    @Volatile
    var mediaSubtitle: String = ""

    @Volatile
    var onMediaAction: ((String) -> Unit)? = null

    fun startOrUpdate(
      context: Context,
      kind: String,
      title: String,
      subtitle: String,
      progress: Int,
      max: Int
    ) {
      activeTasks[kind] = TaskEntry(kind, title, subtitle, progress, max)
      if (kind == "tts") {
        mediaTitle = title
        mediaSubtitle = subtitle
        mediaPlaying = true
      }
      dispatchSync(context)
    }

    fun stopKind(context: Context, kind: String) {
      activeTasks.remove(kind)
      if (kind == "tts") {
        mediaPlaying = false
      }
      if (activeTasks.isEmpty()) {
        try {
          context.stopService(Intent(context, InkForgeForegroundService::class.java))
        } catch (_: Throwable) {
        }
      } else {
        dispatchSync(context)
      }
    }

    fun updateMediaState(context: Context, playing: Boolean, title: String, subtitle: String) {
      mediaPlaying = playing
      mediaTitle = title.ifBlank { "墨铸听书" }
      mediaSubtitle = subtitle
      if (activeTasks.containsKey("tts")) {
        activeTasks["tts"] = TaskEntry("tts", mediaTitle, mediaSubtitle, 0, 0)
        dispatchSync(context)
      }
    }

    private fun dispatchSync(context: Context) {
      try {
        val intent = Intent(context, InkForgeForegroundService::class.java).apply {
          action = ACTION_SYNC
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (_: Throwable) {
        // Android 14+ 后台拉起受限时静默降级，避免崩溃
      }
    }
  }

  private var mediaSession: MediaSession? = null
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onCreate() {
    super.onCreate()
    ensureChannel()
    initMediaSession()
    acquireWakeLock()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_MEDIA_TOGGLE -> {
        onMediaAction?.invoke(if (mediaPlaying) "pause" else "play")
      }
      ACTION_MEDIA_NEXT -> {
        onMediaAction?.invoke("next")
      }
      ACTION_MEDIA_STOP -> {
        onMediaAction?.invoke("stop")
        activeTasks.remove("tts")
        mediaPlaying = false
      }
    }

    if (activeTasks.isEmpty()) {
      // Android 8+ 通过 startForegroundService 拉起后必须在 stopSelf 前调用一次 startForeground，防止 ForegroundServiceDidNotStartInTimeException
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && intent?.action == ACTION_SYNC) {
        startForegroundTyped(buildNotification())
      }
      stopForegroundCompat()
      stopSelf()
      return START_NOT_STICKY
    }

    acquireWakeLock()
    updateMediaSessionMetadata()
    val notification = buildNotification()
    startForegroundTyped(notification)
    return START_STICKY
  }

  override fun onDestroy() {
    releaseWakeLock()
    try {
      mediaSession?.isActive = false
      mediaSession?.release()
    } catch (_: Throwable) {
    }
    mediaSession = null
    super.onDestroy()
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = getSystemService(NotificationManager::class.java) ?: return
      if (nm.getNotificationChannel(CHANNEL_ID) == null) {
        val ch = NotificationChannel(
          CHANNEL_ID,
          "墨铸阅读后台下载与听书",
          NotificationManager.IMPORTANCE_LOW
        ).apply {
          description = "保持后台抓书、全网搜书与语音听书在切后台或锁屏时不中断"
          setSound(null, null)
          enableVibration(false)
          setShowBadge(false)
        }
        nm.createNotificationChannel(ch)
      }
    }
  }

  private fun initMediaSession() {
    try {
      val session = MediaSession(this, "InkForgeReaderTTS")
      session.setCallback(object : MediaSession.Callback() {
        override fun onPlay() {
          onMediaAction?.invoke("play")
        }

        override fun onPause() {
          onMediaAction?.invoke("pause")
        }

        override fun onSkipToNext() {
          onMediaAction?.invoke("next")
        }

        override fun onSkipToPrevious() {
          onMediaAction?.invoke("prev")
        }

        override fun onStop() {
          onMediaAction?.invoke("stop")
        }
      })
      session.isActive = true
      mediaSession = session
    } catch (_: Throwable) {
    }
  }

  private fun updateMediaSessionMetadata() {
    val session = mediaSession ?: return
    val hasTts = activeTasks.containsKey("tts")
    try {
      session.isActive = hasTts
      if (!hasTts) return
      val actions =
        PlaybackState.ACTION_PLAY or
          PlaybackState.ACTION_PAUSE or
          PlaybackState.ACTION_PLAY_PAUSE or
          PlaybackState.ACTION_SKIP_TO_NEXT or
          PlaybackState.ACTION_SKIP_TO_PREVIOUS or
          PlaybackState.ACTION_STOP
      val state = PlaybackState.Builder()
        .setActions(actions)
        .setState(
          if (mediaPlaying) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
          PlaybackState.PLAYBACK_POSITION_UNKNOWN,
          1.0f
        )
        .build()
      session.setPlaybackState(state)
      val meta = MediaMetadata.Builder()
        .putString(MediaMetadata.METADATA_KEY_TITLE, mediaTitle)
        .putString(MediaMetadata.METADATA_KEY_ARTIST, mediaSubtitle.ifBlank { "墨铸阅读" })
        .build()
      session.setMetadata(meta)
    } catch (_: Throwable) {
    }
  }

  private fun buildNotification(): Notification {
    val launchIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val piFlags =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      } else {
        PendingIntent.FLAG_UPDATE_CURRENT
      }
    val contentPi = PendingIntent.getActivity(this, 0, launchIntent, piFlags)

    val primary =
      activeTasks["download"] ?: activeTasks["tts"] ?: activeTasks["search"]
        ?: TaskEntry("download", "墨铸阅读", "后台运行中", 0, 0)

    val builder =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Notification.Builder(this, CHANNEL_ID)
      } else {
        @Suppress("DEPRECATION")
        Notification.Builder(this)
      }

    builder
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(primary.title.ifBlank { "墨铸阅读" })
      .setContentText(primary.subtitle.ifBlank { "后台任务运行中" })
      .setContentIntent(contentPi)
      .setOngoing(true)
      .setOnlyAlertOnce(true)

    if (activeTasks.containsKey("tts")) {
      val toggleIntent = PendingIntent.getService(
        this,
        1,
        Intent(this, InkForgeForegroundService::class.java).setAction(ACTION_MEDIA_TOGGLE),
        piFlags
      )
      val nextIntent = PendingIntent.getService(
        this,
        2,
        Intent(this, InkForgeForegroundService::class.java).setAction(ACTION_MEDIA_NEXT),
        piFlags
      )
      val stopIntent = PendingIntent.getService(
        this,
        3,
        Intent(this, InkForgeForegroundService::class.java).setAction(ACTION_MEDIA_STOP),
        piFlags
      )
      @Suppress("DEPRECATION")
      builder.addAction(
        if (mediaPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
        if (mediaPlaying) "暂停" else "继续",
        toggleIntent
      )
      @Suppress("DEPRECATION")
      builder.addAction(android.R.drawable.ic_media_next, "下一段", nextIntent)
      @Suppress("DEPRECATION")
      builder.addAction(android.R.drawable.ic_menu_close_clear_cancel, "停止", stopIntent)

      mediaSession?.sessionToken?.let { token ->
        val style = Notification.MediaStyle()
          .setMediaSession(token)
          .setShowActionsInCompactView(0, 1)
        builder.style = style
      }
    } else if (primary.kind == "download" || primary.kind == "search") {
      if (primary.max > 0) {
        builder.setProgress(primary.max, primary.progress.coerceIn(0, primary.max), false)
      } else {
        builder.setProgress(0, 0, true)
      }
    }

    return builder.build()
  }

  private fun startForegroundTyped(notification: Notification) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        var fgsType = 0
        if (activeTasks.containsKey("download") || activeTasks.containsKey("search")) {
          fgsType = fgsType or ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        }
        if (activeTasks.containsKey("tts")) {
          fgsType = fgsType or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        }
        if (fgsType == 0) {
          fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        }
        startForeground(NOTIF_ID, notification, fgsType)
      } else {
        startForeground(NOTIF_ID, notification)
      }
    } catch (_: Throwable) {
      // 忽略 OEM 限制导致的异常，保证主进程稳定
    }
  }

  private fun stopForegroundCompat() {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(STOP_FOREGROUND_REMOVE)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(true)
      }
    } catch (_: Throwable) {
    }
  }

  private fun acquireWakeLock() {
    try {
      val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
      if (wakeLock == null) {
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "InkForgeReader::BgWork").apply {
          setReferenceCounted(false)
        }
      }
      // setReferenceCounted(false) 下重复 acquire 可安全续期 45 分钟，避免长任务超时失锁
      wakeLock?.acquire(45L * 60L * 1000L)
    } catch (_: Throwable) {
    }
  }

  private fun releaseWakeLock() {
    try {
      if (wakeLock?.isHeld == true) {
        wakeLock?.release()
      }
    } catch (_: Throwable) {
    }
    wakeLock = null
  }
}
