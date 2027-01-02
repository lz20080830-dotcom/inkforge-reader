package com.inkforge.reader

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.widget.RemoteViews
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import kotlin.math.abs
import kotlin.math.max

object InkForgeWidgetStore {
  private const val PREFS_NAME = "inkforge_widget_prefs"
  private const val COVER_FILENAME = "widget_cover_thumb.png"

  const val EXTRA_WIDGET_ACTION = "inkforge_widget_action"
  const val EXTRA_WIDGET_BOOK_ID = "inkforge_widget_book_id"

  private data class CoverPalette(val topColor: Int, val bottomColor: Int, val accentColor: Int)

  private val PALETTES = listOf(
    CoverPalette(Color.parseColor("#283954"), Color.parseColor("#141E2E"), Color.parseColor("#D9C5A0")),
    CoverPalette(Color.parseColor("#2D3633"), Color.parseColor("#151B19"), Color.parseColor("#C9C2AD")),
    CoverPalette(Color.parseColor("#4A372A"), Color.parseColor("#231912"), Color.parseColor("#DEC59C")),
    CoverPalette(Color.parseColor("#4A2B2C"), Color.parseColor("#211213"), Color.parseColor("#E0C3AE")),
    CoverPalette(Color.parseColor("#2D3E47"), Color.parseColor("#162025"), Color.parseColor("#C8D2CE"))
  )

  private fun hashTitle(s: String): Int {
    var h = 0
    for (ch in s) {
      h = h * 31 + ch.code
    }
    return abs(h)
  }

  fun syncFromWebJson(context: Context, payloadJson: String) {
    try {
      val obj = JSONObject(payloadJson)
      val hasBook = obj.optBoolean("hasBook", true)
      val bookId = obj.optString("bookId", "")
      val title = obj.optString("title", "青灯墨韵录").ifBlank { "青灯墨韵录" }
      val author = obj.optString("author", "佚名")
      val chapterTitle = obj.optString("chapterTitle", "")
      val progressPct = obj.optInt("progressPct", 0).coerceIn(0, 100)
      val bookCount = obj.optInt("bookCount", if (hasBook) 1 else 0).coerceAtLeast(0)
      val coverKey = obj.optString("coverKey", "")
      val coverDataUrl = obj.optString("coverDataUrl", "__keep__")

      val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      val prevCoverKey = prefs.getString("coverKey", "") ?: ""

      prefs.edit()
        .putBoolean("hasBook", hasBook)
        .putString("bookId", bookId)
        .putString("title", title)
        .putString("author", author)
        .putString("chapterTitle", chapterTitle)
        .putInt("progressPct", progressPct)
        .putInt("bookCount", bookCount)
        .putString("coverKey", coverKey)
        .apply()

      val coverFile = File(context.filesDir, COVER_FILENAME)
      if (coverDataUrl != "__keep__" || prevCoverKey != coverKey || !coverFile.exists()) {
        val rawCover = if (coverDataUrl == "__keep__") "" else coverDataUrl
        val bmp = buildCoverBitmap(rawCover, title, author)
        saveCoverFile(coverFile, bmp)
      }

      updateAllWidgets(context)
    } catch (_: Throwable) {
    }
  }

  private fun saveCoverFile(file: File, bmp: Bitmap) {
    try {
      FileOutputStream(file).use { out ->
        bmp.compress(Bitmap.CompressFormat.PNG, 92, out)
        out.flush()
      }
    } catch (_: Throwable) {
    }
  }

  private fun loadOrCreateCover(context: Context, title: String, author: String): Bitmap {
    val file = File(context.filesDir, COVER_FILENAME)
    if (file.exists()) {
      try {
        val decoded = BitmapFactory.decodeFile(file.absolutePath)
        if (decoded != null) return decoded
      } catch (_: Throwable) {
      }
    }
    val generated = buildCoverBitmap("", title, author)
    saveCoverFile(file, generated)
    return generated
  }

  private fun buildCoverBitmap(coverDataUrl: String, title: String, author: String): Bitmap {
    val targetW = 132
    val targetH = 184
    val out = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(out)
    val rectF = RectF(0f, 0f, targetW.toFloat(), targetH.toFloat())
    val radius = 14f

    val clipPath = Path().apply {
      addRoundRect(rectF, radius, radius, Path.Direction.CW)
    }
    canvas.save()
    canvas.clipPath(clipPath)

    var drewImage = false
    if (coverDataUrl.startsWith("data:image/") && coverDataUrl.contains(";base64,")) {
      try {
        val b64 = coverDataUrl.substringAfter(";base64,")
        val bytes = Base64.decode(b64, Base64.DEFAULT)
        val raw = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        if (raw != null && raw.width > 0 && raw.height > 0) {
          val scale = max(targetW.toFloat() / raw.width, targetH.toFloat() / raw.height)
          val sw = (raw.width * scale).toInt()
          val sh = (raw.height * scale).toInt()
          val dx = (targetW - sw) / 2
          val dy = (targetH - sh) / 2
          val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
          canvas.drawBitmap(raw, null, Rect(dx, dy, dx + sw, dy + sh), paint)
          drewImage = true
        }
      } catch (_: Throwable) {
      }
    }

    if (!drewImage) {
      val palette = PALETTES[hashTitle(title) % PALETTES.size]
      val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = LinearGradient(
          0f,
          0f,
          targetW.toFloat(),
          targetH.toFloat(),
          palette.topColor,
          palette.bottomColor,
          Shader.TileMode.CLAMP
        )
      }
      canvas.drawRect(rectF, bgPaint)

      // 纤细内框线
      val framePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.5f
        color = palette.accentColor
        alpha = 64
      }
      canvas.drawRoundRect(RectF(18f, 12f, targetW - 10f, targetH - 12f), 4f, 4f, framePaint)

      // 左上朱砂印章
      val sealPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#C24531")
      }
      val sealRect = RectF(24f, 18f, 46f, 40f)
      canvas.drawRoundRect(sealRect, 4f, 4f, sealPaint)

      val sealChar = title.trim().firstOrNull()?.toString() ?: "墨"
      val sealTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#FAF7F1")
        textSize = 13f
        typeface = Typeface.create(Typeface.SERIF, Typeface.BOLD)
        textAlign = Paint.Align.CENTER
      }
      val sealBaseline = sealRect.centerY() - (sealTextPaint.descent() + sealTextPaint.ascent()) / 2f
      canvas.drawText(sealChar, sealRect.centerX(), sealBaseline, sealTextPaint)

      // 居中书名（最多分 3 行，每行 4 字）
      val cleanTitle = title.trim().take(12)
      val lines = cleanTitle.chunked(4).take(3)
      val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#F6F1E6")
        textSize = 18f
        typeface = Typeface.create(Typeface.SERIF, Typeface.BOLD)
        textAlign = Paint.Align.CENTER
      }
      val lineGap = 24f
      val startY = (targetH / 2f) - ((lines.size - 1) * lineGap / 2f) + 4f
      val centerX = (targetW + 8f) / 2f
      for ((idx, line) in lines.withIndex()) {
        canvas.drawText(line, centerX, startY + idx * lineGap, titlePaint)
      }

      // 底部作者
      val authorLabel = author.trim().ifBlank { "墨铸书坊" }.take(6)
      val authorPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = palette.accentColor
        alpha = 210
        textSize = 11.5f
        textAlign = Paint.Align.CENTER
      }
      canvas.drawText(authorLabel, centerX, targetH - 20f, authorPaint)
    }

    // 左侧精装书脊阴影凹槽
    val spinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      shader = LinearGradient(
        0f,
        0f,
        16f,
        0f,
        Color.argb(115, 0, 0, 0),
        Color.TRANSPARENT,
        Shader.TileMode.CLAMP
      )
    }
    canvas.drawRect(0f, 0f, 16f, targetH.toFloat(), spinePaint)

    val groovePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(42, 255, 255, 255)
      strokeWidth = 1f
    }
    canvas.drawLine(11f, 0f, 11f, targetH.toFloat(), groovePaint)

    canvas.restore()
    return out
  }

  private fun buildActionPendingIntent(
    context: Context,
    action: String,
    bookId: String,
    requestCode: Int
  ): PendingIntent {
    val intent = Intent(context, MainActivity::class.java).apply {
      setAction("com.inkforge.reader.WIDGET_ACTION_$action")
      data = Uri.parse("inkforge://widget/$action?book=${Uri.encode(bookId)}")
      putExtra(EXTRA_WIDGET_ACTION, action)
      putExtra(EXTRA_WIDGET_BOOK_ID, bookId)
      addFlags(
        Intent.FLAG_ACTIVITY_NEW_TASK or
          Intent.FLAG_ACTIVITY_CLEAR_TOP or
          Intent.FLAG_ACTIVITY_SINGLE_TOP
      )
    }
    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    } else {
      PendingIntent.FLAG_UPDATE_CURRENT
    }
    return PendingIntent.getActivity(context, requestCode, intent, flags)
  }

  fun buildCardRemoteViews(context: Context): RemoteViews {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val hasBook = prefs.getBoolean("hasBook", true)
    val bookId = prefs.getString("bookId", "") ?: ""
    val title = prefs.getString("title", "青灯墨韵录") ?: "青灯墨韵录"
    val author = prefs.getString("author", "墨铸书坊") ?: "墨铸书坊"
    val chapterTitle = prefs.getString("chapterTitle", "") ?: ""
    val progressPct = prefs.getInt("progressPct", 0).coerceIn(0, 100)
    val bookCount = prefs.getInt("bookCount", if (hasBook) 1 else 0)

    val views = RemoteViews(context.packageName, R.layout.widget_inkforge_card)

    if (hasBook) {
      val sub = if (chapterTitle.isNotBlank()) {
        "$chapterTitle · $progressPct%"
      } else {
        "${author.ifBlank { "佚名" }} · 已读 $progressPct%"
      }
      views.setTextViewText(R.id.widget_badge, "最近阅读")
      views.setTextViewText(R.id.widget_shelf_count, if (bookCount > 0) "藏书 $bookCount 部" else "墨铸书架")
      views.setTextViewText(R.id.widget_book_title, title)
      views.setTextViewText(R.id.widget_book_subtitle, sub)
      views.setProgressBar(R.id.widget_book_progress, 100, progressPct, false)
      views.setTextViewText(R.id.widget_cta_label, "继续")
      views.setImageViewBitmap(R.id.widget_book_cover, loadOrCreateCover(context, title, author))

      val continuePi = buildActionPendingIntent(context, "continue", bookId, 4101)
      views.setOnClickPendingIntent(R.id.widget_hero_zone, continuePi)
      views.setOnClickPendingIntent(R.id.widget_btn_continue, continuePi)
    } else {
      views.setTextViewText(R.id.widget_badge, "墨铸阅读")
      views.setTextViewText(R.id.widget_shelf_count, "书架空置")
      views.setTextViewText(R.id.widget_book_title, "书架暂无藏书")
      views.setTextViewText(R.id.widget_book_subtitle, "轻点全网搜书或导入本地书籍")
      views.setProgressBar(R.id.widget_book_progress, 100, 0, false)
      views.setTextViewText(R.id.widget_cta_label, "搜书")
      views.setImageViewBitmap(R.id.widget_book_cover, buildCoverBitmap("", "墨铸阅读", "书架"))

      val searchPi = buildActionPendingIntent(context, "search", "", 4102)
      views.setOnClickPendingIntent(R.id.widget_hero_zone, searchPi)
      views.setOnClickPendingIntent(R.id.widget_btn_continue, searchPi)
    }

    views.setOnClickPendingIntent(
      R.id.widget_btn_shelf,
      buildActionPendingIntent(context, "shelf", "", 4103)
    )
    views.setOnClickPendingIntent(
      R.id.widget_btn_search,
      buildActionPendingIntent(context, "search", "", 4104)
    )
    views.setOnClickPendingIntent(
      R.id.widget_btn_scraper,
      buildActionPendingIntent(context, "scraper", "", 4105)
    )
    views.setOnClickPendingIntent(
      R.id.widget_btn_import,
      buildActionPendingIntent(context, "import", "", 4106)
    )

    return views
  }

  fun buildMiniRemoteViews(context: Context): RemoteViews {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val hasBook = prefs.getBoolean("hasBook", true)
    val bookId = prefs.getString("bookId", "") ?: ""
    val title = prefs.getString("title", "青灯墨韵录") ?: "青灯墨韵录"
    val author = prefs.getString("author", "墨铸书坊") ?: "墨铸书坊"
    val chapterTitle = prefs.getString("chapterTitle", "") ?: ""
    val progressPct = prefs.getInt("progressPct", 0).coerceIn(0, 100)

    val views = RemoteViews(context.packageName, R.layout.widget_inkforge_mini)

    if (hasBook) {
      val sub = if (chapterTitle.isNotBlank()) {
        "$progressPct% · $chapterTitle"
      } else {
        "已读 $progressPct% · ${author.ifBlank { "佚名" }}"
      }
      views.setTextViewText(R.id.widget_mini_title, title)
      views.setTextViewText(R.id.widget_mini_subtitle, sub)
      views.setTextViewText(R.id.widget_mini_cta_label, "续读")
      views.setImageViewBitmap(R.id.widget_mini_cover, loadOrCreateCover(context, title, author))

      val continuePi = buildActionPendingIntent(context, "continue", bookId, 4201)
      views.setOnClickPendingIntent(R.id.widget_mini_continue, continuePi)
      views.setOnClickPendingIntent(R.id.widget_mini_btn_read, continuePi)
    } else {
      views.setTextViewText(R.id.widget_mini_title, "墨铸阅读")
      views.setTextViewText(R.id.widget_mini_subtitle, "轻点搜书或导入本地书籍")
      views.setTextViewText(R.id.widget_mini_cta_label, "搜书")
      views.setImageViewBitmap(R.id.widget_mini_cover, buildCoverBitmap("", "墨铸阅读", "书架"))

      val searchPi = buildActionPendingIntent(context, "search", "", 4202)
      views.setOnClickPendingIntent(R.id.widget_mini_continue, searchPi)
      views.setOnClickPendingIntent(R.id.widget_mini_btn_read, searchPi)
    }

    views.setOnClickPendingIntent(
      R.id.widget_mini_btn_search,
      buildActionPendingIntent(context, "search", "", 4203)
    )
    views.setOnClickPendingIntent(
      R.id.widget_mini_btn_import,
      buildActionPendingIntent(context, "import", "", 4204)
    )

    return views
  }

  fun updateAllWidgets(context: Context) {
    try {
      val mgr = AppWidgetManager.getInstance(context)
      val cardIds = mgr.getAppWidgetIds(ComponentName(context, InkForgeCardWidgetProvider::class.java))
      if (cardIds != null && cardIds.isNotEmpty()) {
        val cardViews = buildCardRemoteViews(context)
        for (id in cardIds) {
          mgr.updateAppWidget(id, cardViews)
        }
      }
      val miniIds = mgr.getAppWidgetIds(ComponentName(context, InkForgeMiniWidgetProvider::class.java))
      if (miniIds != null && miniIds.isNotEmpty()) {
        val miniViews = buildMiniRemoteViews(context)
        for (id in miniIds) {
          mgr.updateAppWidget(id, miniViews)
        }
      }
    } catch (_: Throwable) {
    }
  }

  fun getStatusJson(context: Context): String {
    return try {
      val mgr = AppWidgetManager.getInstance(context)
      val cardCount = mgr.getAppWidgetIds(ComponentName(context, InkForgeCardWidgetProvider::class.java))?.size ?: 0
      val miniCount = mgr.getAppWidgetIds(ComponentName(context, InkForgeMiniWidgetProvider::class.java))?.size ?: 0
      val pinSupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && mgr.isRequestPinAppWidgetSupported
      JSONObject()
        .put("ok", true)
        .put("cardCount", cardCount)
        .put("miniCount", miniCount)
        .put("pinSupported", pinSupported)
        .toString()
    } catch (e: Throwable) {
      JSONObject()
        .put("ok", false)
        .put("cardCount", 0)
        .put("miniCount", 0)
        .put("pinSupported", false)
        .put("error", e.message ?: e.toString())
        .toString()
    }
  }

  fun requestPinWidget(context: Context, kind: String): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return JSONObject()
        .put("ok", false)
        .put("pinSupported", false)
        .put("reason", "当前 Android 版本低于 8.0，请在桌面长按空白处手动添加小组件")
        .toString()
    }
    return try {
      val mgr = AppWidgetManager.getInstance(context)
      if (!mgr.isRequestPinAppWidgetSupported) {
        return JSONObject()
          .put("ok", false)
          .put("pinSupported", false)
          .put("reason", "当前系统桌面不支持应用内一键固定，请在桌面双指捏合或长按空白处选择「小组件 → 墨铸阅读」")
          .toString()
      }
      val providerClass = if (kind == "mini") {
        InkForgeMiniWidgetProvider::class.java
      } else {
        InkForgeCardWidgetProvider::class.java
      }
      val preview = if (kind == "mini") buildMiniRemoteViews(context) else buildCardRemoteViews(context)
      val extras = Bundle().apply {
        putParcelable(AppWidgetManager.EXTRA_APPWIDGET_PREVIEW, preview)
      }
      val accepted = mgr.requestPinAppWidget(ComponentName(context, providerClass), extras, null)
      JSONObject()
        .put("ok", accepted)
        .put("pinSupported", true)
        .toString()
    } catch (e: Throwable) {
      JSONObject()
        .put("ok", false)
        .put("pinSupported", false)
        .put("reason", e.message ?: e.toString())
        .toString()
    }
  }
}

class InkForgeCardWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
    val views = InkForgeWidgetStore.buildCardRemoteViews(context)
    for (id in appWidgetIds) {
      appWidgetManager.updateAppWidget(id, views)
    }
  }
}

class InkForgeMiniWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
    val views = InkForgeWidgetStore.buildMiniRemoteViews(context)
    for (id in appWidgetIds) {
      appWidgetManager.updateAppWidget(id, views)
    }
  }
}
