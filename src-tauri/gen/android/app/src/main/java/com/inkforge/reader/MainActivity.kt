package com.inkforge.reader

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Base64
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import kotlin.concurrent.thread

private class AndroidFileBridge(private val activity: MainActivity) {
  private fun sanitizeName(raw: String): String {
    val cleaned = raw.replace(Regex("[\\\\/:*?\"<>|\\x00-\\x1f]"), "_").trim().trim('.')
    return if (cleaned.isEmpty()) "inkforge-export.epub" else cleaned
  }

  private fun uniqueFile(dir: File, name: String): File {
    val base = File(dir, name)
    if (!base.exists()) return base
    val dot = name.lastIndexOf('.')
    val stem = if (dot > 0) name.substring(0, dot) else name
    val ext = if (dot > 0) name.substring(dot) else ""
    for (i in 1..999) {
      val cand = File(dir, "$stem ($i)$ext")
      if (!cand.exists()) return cand
    }
    return base
  }

  private fun jsonOk(savedPath: String, bytesWritten: Int): String {
    return JSONObject()
      .put("ok", true)
      .put("savedPath", savedPath)
      .put("bytesWritten", bytesWritten)
      .toString()
  }

  private fun jsonErr(msg: String): String {
    return JSONObject()
      .put("ok", false)
      .put("error", msg)
      .toString()
  }

  @JavascriptInterface
  fun saveToDownloads(filename: String, mimeType: String, base64Data: String): String {
    return try {
      val safeName = sanitizeName(filename)
      val cleanMime = mimeType.substringBefore(';').trim().ifEmpty { "application/octet-stream" }
      val bytes = Base64.decode(base64Data.trim(), Base64.DEFAULT)

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val resolver = activity.contentResolver
        val relPath = "${Environment.DIRECTORY_DOWNLOADS}/InkForgeReader"
        val values = ContentValues().apply {
          put(MediaStore.Downloads.DISPLAY_NAME, safeName)
          put(MediaStore.Downloads.MIME_TYPE, cleanMime)
          put(MediaStore.Downloads.RELATIVE_PATH, relPath)
          put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
          ?: return jsonErr("无法创建下载文件记录（MediaStore 返回空）")
        try {
          resolver.openOutputStream(uri)?.use { out ->
            out.write(bytes)
            out.flush()
          } ?: run {
            resolver.delete(uri, null, null)
            return jsonErr("无法打开下载目录写入流")
          }
          values.clear()
          values.put(MediaStore.Downloads.IS_PENDING, 0)
          resolver.update(uri, values, null, null)
          jsonOk("Download/InkForgeReader/$safeName", bytes.size)
        } catch (e: Throwable) {
          try {
            resolver.delete(uri, null, null)
          } catch (_: Throwable) {
          }
          jsonErr(e.message ?: e.toString())
        }
      } else {
        @Suppress("DEPRECATION")
        val pubBase = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
        val candidates = listOfNotNull(
          File(pubBase, "InkForgeReader"),
          activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)?.let { File(it, "InkForgeReader") }
        )
        var lastErr: Throwable? = null
        for (dir in candidates) {
          try {
            if (!dir.exists()) dir.mkdirs()
            val target = uniqueFile(dir, safeName)
            FileOutputStream(target).use { out ->
              out.write(bytes)
              out.flush()
            }
            return jsonOk(target.absolutePath, bytes.size)
          } catch (e: Throwable) {
            lastErr = e
          }
        }
        jsonErr(lastErr?.message ?: "写入下载目录失败")
      }
    } catch (e: Throwable) {
      jsonErr(e.message ?: e.toString())
    }
  }

  @JavascriptInterface
  fun shareFile(filename: String, mimeType: String, base64Data: String): String {
    return try {
      val safeName = sanitizeName(filename)
      val cleanMime = mimeType.substringBefore(';').trim().ifEmpty { "application/octet-stream" }
      val bytes = Base64.decode(base64Data.trim(), Base64.DEFAULT)
      val exportDir = File(activity.cacheDir, "exports")
      if (!exportDir.exists()) exportDir.mkdirs()
      val target = File(exportDir, safeName)
      FileOutputStream(target).use { out ->
        out.write(bytes)
        out.flush()
      }
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", target)
      activity.runOnUiThread {
        val sendIntent = Intent(Intent.ACTION_SEND).apply {
          type = cleanMime
          putExtra(Intent.EXTRA_STREAM, uri)
          putExtra(Intent.EXTRA_TITLE, safeName)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(sendIntent, "分享或保存：$safeName").apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.startActivity(chooser)
      }
      jsonOk(target.absolutePath, bytes.size)
    } catch (e: Throwable) {
      jsonErr(e.message ?: e.toString())
    }
  }
}

private class AndroidTtsBridge(
  activity: MainActivity,
  private val webView: WebView
) : TextToSpeech.OnInitListener {
  @Volatile
  private var ready: Boolean = false
  private val tts: TextToSpeech = TextToSpeech(activity.applicationContext, this)

  override fun onInit(status: Int) {
    if (status == TextToSpeech.SUCCESS) {
      val zhRes = tts.setLanguage(Locale.SIMPLIFIED_CHINESE)
      if (zhRes == TextToSpeech.LANG_MISSING_DATA || zhRes == TextToSpeech.LANG_NOT_SUPPORTED) {
        val fallbackRes = tts.setLanguage(Locale.CHINESE)
        if (fallbackRes == TextToSpeech.LANG_MISSING_DATA || fallbackRes == TextToSpeech.LANG_NOT_SUPPORTED) {
          tts.setLanguage(Locale.getDefault())
        }
      }
      tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}
        override fun onDone(utteranceId: String?) {
          notifyDone(utteranceId)
        }
        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) {
          notifyDone(utteranceId)
        }
        override fun onError(utteranceId: String?, errorCode: Int) {
          notifyDone(utteranceId)
        }
      })
      ready = true
    }
  }

  private fun notifyDone(utteranceId: String?) {
    val safeId = (utteranceId ?: "").replace(Regex("[^a-zA-Z0-9_-]"), "")
    webView.post {
      webView.evaluateJavascript(
        "window.__inkforgeTtsDone && window.__inkforgeTtsDone('$safeId')",
        null
      )
    }
  }

  @JavascriptInterface
  fun isAvailable(): Boolean = ready

  @JavascriptInterface
  fun speak(text: String, rate: Float, utteranceId: String): Boolean {
    if (!ready || text.isBlank()) return false
    return try {
      val clamped = rate.coerceIn(0.5f, 2.5f)
      tts.setSpeechRate(clamped)
      tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, utteranceId) == TextToSpeech.SUCCESS
    } catch (_: Throwable) {
      false
    }
  }

  @JavascriptInterface
  fun stop() {
    try {
      tts.stop()
    } catch (_: Throwable) {
    }
  }

  fun shutdown() {
    try {
      tts.stop()
      tts.shutdown()
    } catch (_: Throwable) {
    }
  }
}

private class AndroidReaderBridge(private val activity: MainActivity) {
  @Volatile
  var volumePagingEnabled: Boolean = false

  @JavascriptInterface
  fun setVolumePaging(enabled: Boolean) {
    volumePagingEnabled = enabled
  }

  @JavascriptInterface
  fun setKeepScreenOn(enabled: Boolean) {
    activity.runOnUiThread {
      if (enabled) {
        activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } else {
        activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    }
  }
}

private class AndroidBookImporter(
  private val activity: MainActivity,
  private val webView: WebView
) {
  private val supportedExt = Regex("\\.(txt|epub|mobi|azw3|kf8|fb2|md|html|htm|cbz|zip)$", RegexOption.IGNORE_CASE)
  private val maxFileBytes = 60L * 1024L * 1024L
  private val maxScanFiles = 400
  private val maxScanDepth = 4

  @JavascriptInterface
  fun isAvailable(): Boolean = true

  private fun queryFileMeta(uri: Uri): Pair<String, Long> {
    var displayName = uri.lastPathSegment?.substringAfterLast('/') ?: "book.txt"
    var size = 0L
    try {
      activity.contentResolver.query(
        uri,
        arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
        null,
        null,
        null
      )?.use { cursor ->
        if (cursor.moveToFirst()) {
          val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
            displayName = cursor.getString(nameIdx) ?: displayName
          }
          val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
          if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
            size = cursor.getLong(sizeIdx)
          }
        }
      }
    } catch (_: Throwable) {
    }
    return Pair(displayName, size)
  }

  private fun emitJs(fnName: String, requestId: String, payloadJson: String) {
    val safeReq = JSONObject.quote(requestId)
    val safePayload = JSONObject.quote(payloadJson)
    webView.post {
      webView.evaluateJavascript(
        "window.$fnName && window.$fnName($safeReq, $safePayload)",
        null
      )
    }
  }

  @JavascriptInterface
  fun pickFiles(requestId: String) {
    activity.runOnUiThread {
      try {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
          putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.launchActivityForResult(intent) { result ->
          val arr = JSONArray()
          if (result?.resultCode == Activity.RESULT_OK && result.data != null) {
            val data = result.data!!
            val uris = mutableListOf<Uri>()
            val clip = data.clipData
            if (clip != null) {
              for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris.add(it) }
              }
            } else {
              data.data?.let { uris.add(it) }
            }
            for (uri in uris) {
              try {
                activity.contentResolver.takePersistableUriPermission(
                  uri,
                  Intent.FLAG_GRANT_READ_URI_PERMISSION
                )
              } catch (_: Throwable) {
              }
              val (name, size) = queryFileMeta(uri)
              arr.put(
                JSONObject()
                  .put("name", name)
                  .put("size", size)
                  .put("uri", uri.toString())
                  .put("relPath", name)
              )
            }
          }
          val resp = JSONObject().put("ok", true).put("files", arr).toString()
          emitJs("__inkforgeAndroidFilesPicked", requestId, resp)
        }
      } catch (e: Throwable) {
        val err = JSONObject().put("ok", false).put("error", e.message ?: e.toString()).toString()
        emitJs("__inkforgeAndroidFilesPicked", requestId, err)
      }
    }
  }

  private fun scanTreeRecursive(
    treeUri: Uri,
    parentDocId: String,
    relPrefix: String,
    depth: Int,
    out: JSONArray
  ) {
    if (depth > maxScanDepth || out.length() >= maxScanFiles) return
    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
    val projection = arrayOf(
      DocumentsContract.Document.COLUMN_DOCUMENT_ID,
      DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE,
      DocumentsContract.Document.COLUMN_SIZE
    )
    try {
      activity.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
        while (cursor.moveToNext() && out.length() < maxScanFiles) {
          val docId = cursor.getString(0) ?: continue
          val name = cursor.getString(1) ?: continue
          val mime = cursor.getString(2) ?: ""
          val size = if (cursor.isNull(3)) 0L else cursor.getLong(3)
          if (name.startsWith(".")) continue
          val relPath = if (relPrefix.isEmpty()) name else "$relPrefix/$name"
          if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
            if (name.equals("Android", ignoreCase = true) && depth == 0) continue
            scanTreeRecursive(treeUri, docId, relPath, depth + 1, out)
          } else if (supportedExt.containsMatchIn(name)) {
            val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
            out.put(
              JSONObject()
                .put("name", name)
                .put("size", size)
                .put("uri", docUri.toString())
                .put("relPath", relPath)
            )
          }
        }
      }
    } catch (_: Throwable) {
    }
  }

  @JavascriptInterface
  fun pickFolder(requestId: String) {
    activity.runOnUiThread {
      try {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.launchActivityForResult(intent) { result ->
          val treeUri = if (result?.resultCode == Activity.RESULT_OK) result.data?.data else null
          if (treeUri == null) {
            val cancelled = JSONObject().put("ok", true).put("cancelled", true).put("files", JSONArray()).toString()
            emitJs("__inkforgeAndroidFolderScanned", requestId, cancelled)
            return@launchActivityForResult
          }
          try {
            activity.contentResolver.takePersistableUriPermission(
              treeUri,
              Intent.FLAG_GRANT_READ_URI_PERMISSION
            )
          } catch (_: Throwable) {
          }
          thread(start = true) {
            try {
              val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
              val folderName = rootDocId.substringAfterLast(':').substringAfterLast('/').ifEmpty { "所选目录" }
              val arr = JSONArray()
              scanTreeRecursive(treeUri, rootDocId, "", 0, arr)
              val resp = JSONObject()
                .put("ok", true)
                .put("cancelled", false)
                .put("folderName", folderName)
                .put("files", arr)
                .toString()
              emitJs("__inkforgeAndroidFolderScanned", requestId, resp)
            } catch (e: Throwable) {
              val err = JSONObject().put("ok", false).put("error", e.message ?: e.toString()).toString()
              emitJs("__inkforgeAndroidFolderScanned", requestId, err)
            }
          }
        }
      } catch (e: Throwable) {
        val err = JSONObject().put("ok", false).put("error", e.message ?: e.toString()).toString()
        emitJs("__inkforgeAndroidFolderScanned", requestId, err)
      }
    }
  }

  @JavascriptInterface
  fun readUriBase64(uriString: String): String {
    return try {
      val uri = Uri.parse(uriString)
      val (name, size) = queryFileMeta(uri)
      if (size > maxFileBytes) {
        return JSONObject().put("ok", false).put("error", "文件超过 60MB 限制（${name}）").toString()
      }
      val bytes = activity.contentResolver.openInputStream(uri)?.use { input ->
        input.readBytes()
      } ?: return JSONObject().put("ok", false).put("error", "无法读取文件：$name").toString()
      if (bytes.size.toLong() > maxFileBytes) {
        return JSONObject().put("ok", false).put("error", "文件超过 60MB 限制（${name}）").toString()
      }
      val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
      JSONObject()
        .put("ok", true)
        .put("name", name)
        .put("size", bytes.size)
        .put("base64", b64)
        .toString()
    } catch (e: Throwable) {
      JSONObject().put("ok", false).put("error", e.message ?: e.toString()).toString()
    }
  }
}

class MainActivity : TauriActivity() {
  override val handleBackNavigation: Boolean = false
  private var ttsBridge: AndroidTtsBridge? = null
  private var fileBridge: AndroidFileBridge? = null
  private var readerBridge: AndroidReaderBridge? = null
  private var bookImporter: AndroidBookImporter? = null
  private var mainWebView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    val paperColor = Color.parseColor("#FAF7F1")
    window.decorView.setBackgroundColor(paperColor)

    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.isAppearanceLightStatusBars = true
    controller.isAppearanceLightNavigationBars = true

    val contentView = findViewById<View>(android.R.id.content)
    contentView?.setBackgroundColor(paperColor)
    if (contentView != null) {
      ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, insets ->
        val bars = insets.getInsets(
          WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        )
        view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
        WindowInsetsCompat.CONSUMED
      }
      ViewCompat.requestApplyInsets(contentView)
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    ttsBridge?.shutdown()
    val bridge = AndroidTtsBridge(this, webView)
    ttsBridge = bridge
    webView.addJavascriptInterface(bridge, "AndroidTTS")

    val exporter = AndroidFileBridge(this)
    fileBridge = exporter
    webView.addJavascriptInterface(exporter, "AndroidExporter")

    val reader = AndroidReaderBridge(this)
    readerBridge = reader
    mainWebView = webView
    webView.addJavascriptInterface(reader, "AndroidReader")

    val importer = AndroidBookImporter(this, webView)
    bookImporter = importer
    webView.addJavascriptInterface(importer, "AndroidBookImporter")

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript(
          "(function(){ return window.__inkforgeHandleBack ? window.__inkforgeHandleBack() : 'exit'; })()"
        ) { result ->
          val clean = result?.trim()?.trim('"') ?: "exit"
          if (clean == "exit") {
            runOnUiThread { finish() }
          }
        }
      }
    })
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (readerBridge?.volumePagingEnabled == true) {
      when (event.keyCode) {
        KeyEvent.KEYCODE_VOLUME_UP -> {
          if (event.action == KeyEvent.ACTION_DOWN) {
            mainWebView?.post {
              mainWebView?.evaluateJavascript(
                "window.__inkforgeVolumeKey && window.__inkforgeVolumeKey('up')",
                null
              )
            }
          }
          return true
        }
        KeyEvent.KEYCODE_VOLUME_DOWN -> {
          if (event.action == KeyEvent.ACTION_DOWN) {
            mainWebView?.post {
              mainWebView?.evaluateJavascript(
                "window.__inkforgeVolumeKey && window.__inkforgeVolumeKey('down')",
                null
              )
            }
          }
          return true
        }
      }
    }
    return super.dispatchKeyEvent(event)
  }

  override fun onDestroy() {
    ttsBridge?.shutdown()
    ttsBridge = null
    readerBridge = null
    bookImporter = null
    mainWebView = null
    super.onDestroy()
  }
}
