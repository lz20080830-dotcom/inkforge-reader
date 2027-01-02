package com.inkforge.reader

import android.Manifest
import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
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
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

private class AndroidFileBridge(private val activity: MainActivity) {
  private data class SaveSession(
    val safeName: String,
    val cleanMime: String,
    val shareMode: Boolean,
    val tempFile: File,
    val stream: FileOutputStream,
    var bytesWritten: Long = 0L
  )

  private val sessions = ConcurrentHashMap<String, SaveSession>()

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

  private fun jsonOk(savedPath: String, bytesWritten: Long): String {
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

  private fun writeStreamToDownloads(input: InputStream, safeName: String, cleanMime: String, totalBytes: Long): String {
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
      return try {
        resolver.openOutputStream(uri)?.use { out ->
          input.copyTo(out, 64 * 1024)
          out.flush()
        } ?: run {
          resolver.delete(uri, null, null)
          return jsonErr("无法打开下载目录写入流")
        }
        values.clear()
        values.put(MediaStore.Downloads.IS_PENDING, 0)
        resolver.update(uri, values, null, null)
        jsonOk("Download/InkForgeReader/$safeName", totalBytes)
      } catch (e: Throwable) {
        try {
          resolver.delete(uri, null, null)
        } catch (_: Throwable) {
        }
        jsonErr(e.message ?: e.toString())
      }
    }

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
          input.copyTo(out, 64 * 1024)
          out.flush()
        }
        return jsonOk(target.absolutePath, totalBytes)
      } catch (e: Throwable) {
        lastErr = e
      }
    }
    return jsonErr(lastErr?.message ?: "写入下载目录失败")
  }

  private fun shareExistingFile(sourceFile: File, safeName: String, cleanMime: String, totalBytes: Long): String {
    val exportDir = File(activity.cacheDir, "exports")
    if (!exportDir.exists()) exportDir.mkdirs()
    val target = File(exportDir, safeName)
    if (sourceFile.absolutePath != target.absolutePath) {
      FileInputStream(sourceFile).use { inp ->
        FileOutputStream(target).use { out ->
          inp.copyTo(out, 64 * 1024)
          out.flush()
        }
      }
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
    return jsonOk(target.absolutePath, totalBytes)
  }

  @JavascriptInterface
  fun beginSaveSession(filename: String, mimeType: String, shareMode: Boolean): String {
    return try {
      val safeName = sanitizeName(filename)
      val cleanMime = mimeType.substringBefore(';').trim().ifEmpty { "application/octet-stream" }
      val stageDir = File(activity.cacheDir, "export_staging")
      if (!stageDir.exists()) stageDir.mkdirs()
      val sessionId = UUID.randomUUID().toString()
      val tempFile = File(stageDir, "$sessionId.part")
      val stream = FileOutputStream(tempFile)
      sessions[sessionId] = SaveSession(safeName, cleanMime, shareMode, tempFile, stream)
      JSONObject().put("ok", true).put("sessionId", sessionId).toString()
    } catch (e: Throwable) {
      jsonErr(e.message ?: e.toString())
    }
  }

  @JavascriptInterface
  fun appendSaveChunk(sessionId: String, base64Chunk: String): String {
    val session = sessions[sessionId] ?: return jsonErr("导出会话不存在或已关闭")
    return try {
      val bytes = Base64.decode(base64Chunk.trim(), Base64.DEFAULT)
      synchronized(session) {
        session.stream.write(bytes)
        session.bytesWritten += bytes.size
      }
      JSONObject().put("ok", true).put("bytesWritten", session.bytesWritten).toString()
    } catch (e: Throwable) {
      abortSaveSession(sessionId)
      jsonErr(e.message ?: e.toString())
    }
  }

  @JavascriptInterface
  fun finishSaveSession(sessionId: String): String {
    val session = sessions.remove(sessionId) ?: return jsonErr("导出会话不存在")
    return try {
      synchronized(session) {
        session.stream.flush()
        session.stream.close()
      }
      val result = if (session.shareMode) {
        shareExistingFile(session.tempFile, session.safeName, session.cleanMime, session.bytesWritten)
      } else {
        FileInputStream(session.tempFile).use { inp ->
          writeStreamToDownloads(inp, session.safeName, session.cleanMime, session.bytesWritten)
        }
      }
      try {
        session.tempFile.delete()
      } catch (_: Throwable) {
      }
      result
    } catch (e: Throwable) {
      try {
        session.tempFile.delete()
      } catch (_: Throwable) {
      }
      jsonErr(e.message ?: e.toString())
    }
  }

  @JavascriptInterface
  fun abortSaveSession(sessionId: String) {
    val session = sessions.remove(sessionId) ?: return
    try {
      session.stream.close()
    } catch (_: Throwable) {
    }
    try {
      session.tempFile.delete()
    } catch (_: Throwable) {
    }
  }

  @JavascriptInterface
  fun saveToDownloads(filename: String, mimeType: String, base64Data: String): String {
    return try {
      val safeName = sanitizeName(filename)
      val cleanMime = mimeType.substringBefore(';').trim().ifEmpty { "application/octet-stream" }
      val bytes = Base64.decode(base64Data.trim(), Base64.DEFAULT)
      bytes.inputStream().use { inp ->
        writeStreamToDownloads(inp, safeName, cleanMime, bytes.size.toLong())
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
      shareExistingFile(target, safeName, cleanMime, bytes.size.toLong())
    } catch (e: Throwable) {
      jsonErr(e.message ?: e.toString())
    }
  }

  fun cleanupAll() {
    for (id in sessions.keys.toList()) {
      abortSaveSession(id)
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

  @JavascriptInterface
  fun setSystemBarStyle(bgHex: String, isLightIcons: Boolean) {
    activity.runOnUiThread {
      try {
        val color = Color.parseColor(bgHex.trim())
        activity.window.decorView.setBackgroundColor(color)
        activity.findViewById<View>(android.R.id.content)?.setBackgroundColor(color)
        val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
        controller.isAppearanceLightStatusBars = !isLightIcons
        controller.isAppearanceLightNavigationBars = !isLightIcons
      } catch (_: Throwable) {
      }
    }
  }
}

private class AndroidBackgroundBridge(private val activity: MainActivity) {
  @Volatile
  private var askedPermission = false

  @JavascriptInterface
  fun requestNotificationPermission() {
    if (askedPermission || Build.VERSION.SDK_INT < 33) return
    askedPermission = true
    activity.runOnUiThread {
      try {
        val granted = ContextCompat.checkSelfPermission(
          activity,
          Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
          ActivityCompat.requestPermissions(
            activity,
            arrayOf(Manifest.permission.POST_NOTIFICATIONS),
            2048
          )
        }
      } catch (_: Throwable) {
      }
    }
  }

  @JavascriptInterface
  fun startOrUpdateTask(kind: String, title: String, subtitle: String, progress: Int, max: Int) {
    InkForgeForegroundService.startOrUpdate(activity.applicationContext, kind, title, subtitle, progress, max)
  }

  @JavascriptInterface
  fun stopTask(kind: String) {
    InkForgeForegroundService.stopKind(activity.applicationContext, kind)
  }

  @JavascriptInterface
  fun updateMediaState(playing: Boolean, title: String, subtitle: String) {
    InkForgeForegroundService.updateMediaState(activity.applicationContext, playing, title, subtitle)
  }
}

private class AndroidBookImporter(
  private val activity: MainActivity,
  private val webView: WebView
) {
  private data class ReadSession(
    val name: String,
    val stream: BufferedInputStream,
    var totalRead: Long = 0L
  )

  private val supportedExt = Regex("\\.(txt|epub|mobi|azw3|kf8|fb2|md|html|htm|cbz|zip)$", RegexOption.IGNORE_CASE)
  private val maxLegacyBytes = 60L * 1024L * 1024L
  private val maxStreamBytes = 150L * 1024L * 1024L
  private val maxScanFiles = 400
  private val maxScanDepth = 4
  private val readSessions = ConcurrentHashMap<String, ReadSession>()
  private val grantedUris = ConcurrentHashMap.newKeySet<String>()

  private fun isUriAuthorized(uri: Uri): Boolean {
    if (!uri.scheme.equals("content", ignoreCase = true)) return false
    val raw = uri.toString()
    if (grantedUris.contains(raw)) return true
    return try {
      activity.contentResolver.persistedUriPermissions.any { perm ->
        if (!perm.isReadPermission) return@any false
        val pStr = perm.uri.toString()
        raw == pStr || raw.startsWith("$pStr/") || raw.startsWith("$pStr%")
      }
    } catch (_: Throwable) {
      false
    }
  }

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
              grantedUris.add(uri.toString())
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
            grantedUris.add(docUri.toString())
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
  fun openReadSession(uriString: String): String {
    return try {
      val uri = Uri.parse(uriString)
      if (!isUriAuthorized(uri)) {
        return JSONObject().put("ok", false).put("error", "未授权的文件 URI，请通过系统选择器重新导入").toString()
      }
      val (name, size) = queryFileMeta(uri)
      if (size > maxStreamBytes) {
        return JSONObject().put("ok", false).put("error", "文件超过 150MB 限制（$name）").toString()
      }
      val rawStream = activity.contentResolver.openInputStream(uri)
        ?: return JSONObject().put("ok", false).put("error", "无法读取文件：$name").toString()
      val sessionId = UUID.randomUUID().toString()
      readSessions[sessionId] = ReadSession(name, BufferedInputStream(rawStream, 64 * 1024))
      JSONObject()
        .put("ok", true)
        .put("sessionId", sessionId)
        .put("name", name)
        .put("size", size)
        .toString()
    } catch (e: Throwable) {
      JSONObject().put("ok", false).put("error", e.message ?: e.toString()).toString()
    }
  }

  @JavascriptInterface
  fun readSessionChunk(sessionId: String, chunkBytes: Int): String {
    val session = readSessions[sessionId]
      ?: return JSONObject().put("ok", false).put("error", "文件读取会话不存在").toString()
    return try {
      val targetSize = chunkBytes.coerceIn(64 * 1024, 4 * 1024 * 1024)
      val buf = ByteArray(targetSize)
      var offset = 0
      var eof = false
      synchronized(session) {
        while (offset < targetSize) {
          val n = session.stream.read(buf, offset, targetSize - offset)
          if (n < 0) {
            eof = true
            break
          }
          offset += n
        }
        session.totalRead += offset
      }
      if (session.totalRead > maxStreamBytes) {
        closeReadSession(sessionId)
        return JSONObject().put("ok", false).put("error", "文件超过 150MB 限制（${session.name}）").toString()
      }
      val b64 = if (offset > 0) Base64.encodeToString(buf, 0, offset, Base64.NO_WRAP) else ""
      if (eof) closeReadSession(sessionId)
      JSONObject()
        .put("ok", true)
        .put("base64", b64)
        .put("eof", eof)
        .toString()
    } catch (e: Throwable) {
      closeReadSession(sessionId)
      JSONObject().put("ok", false).put("error", e.message ?: e.toString()).toString()
    }
  }

  @JavascriptInterface
  fun closeReadSession(sessionId: String) {
    val session = readSessions.remove(sessionId) ?: return
    try {
      session.stream.close()
    } catch (_: Throwable) {
    }
  }

  @JavascriptInterface
  fun readUriBase64(uriString: String): String {
    return try {
      val uri = Uri.parse(uriString)
      if (!isUriAuthorized(uri)) {
        return JSONObject().put("ok", false).put("error", "未授权的文件 URI，请通过系统选择器重新导入").toString()
      }
      val (name, size) = queryFileMeta(uri)
      if (size > maxLegacyBytes) {
        return JSONObject().put("ok", false).put("error", "文件超过 60MB 限制（${name}）").toString()
      }
      val bytes = activity.contentResolver.openInputStream(uri)?.use { input ->
        val out = ByteArrayOutputStream()
        val buf = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
          val n = input.read(buf)
          if (n < 0) break
          total += n
          if (total > maxLegacyBytes) {
            return JSONObject().put("ok", false).put("error", "文件超过 60MB 限制（${name}）").toString()
          }
          out.write(buf, 0, n)
        }
        out.toByteArray()
      } ?: return JSONObject().put("ok", false).put("error", "无法读取文件：$name").toString()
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

  fun cleanupAll() {
    for (id in readSessions.keys.toList()) {
      closeReadSession(id)
    }
  }
}

private class AndroidWidgetBridge(private val activity: MainActivity) {
  @JavascriptInterface
  fun isAvailable(): Boolean = true

  @JavascriptInterface
  fun syncState(payloadJson: String) {
    thread(start = true) {
      InkForgeWidgetStore.syncFromWebJson(activity.applicationContext, payloadJson)
    }
  }

  @JavascriptInterface
  fun getStatus(): String {
    return InkForgeWidgetStore.getStatusJson(activity.applicationContext)
  }

  @JavascriptInterface
  fun requestPin(kind: String): String {
    return InkForgeWidgetStore.requestPinWidget(activity, kind)
  }

  @JavascriptInterface
  fun consumePendingAction(): String {
    return activity.takePendingWidgetAction()
  }
}

class MainActivity : TauriActivity() {
  override val handleBackNavigation: Boolean = false
  private var ttsBridge: AndroidTtsBridge? = null
  private var fileBridge: AndroidFileBridge? = null
  private var readerBridge: AndroidReaderBridge? = null
  private var bgBridge: AndroidBackgroundBridge? = null
  private var bookImporter: AndroidBookImporter? = null
  private var widgetBridge: AndroidWidgetBridge? = null
  private var mainWebView: WebView? = null
  @Volatile
  private var pendingWidgetActionJson: String? = null

  fun takePendingWidgetAction(): String {
    synchronized(this) {
      val current = pendingWidgetActionJson ?: ""
      pendingWidgetActionJson = null
      return current
    }
  }

  private fun captureWidgetIntent(incoming: Intent?): String? {
    if (incoming == null) return null
    val action = incoming.getStringExtra(InkForgeWidgetStore.EXTRA_WIDGET_ACTION)?.trim().orEmpty()
    if (action.isEmpty()) return null
    val bookId = incoming.getStringExtra(InkForgeWidgetStore.EXTRA_WIDGET_BOOK_ID)?.trim().orEmpty()
    incoming.removeExtra(InkForgeWidgetStore.EXTRA_WIDGET_ACTION)
    incoming.removeExtra(InkForgeWidgetStore.EXTRA_WIDGET_BOOK_ID)
    val json = JSONObject()
      .put("action", action)
      .put("bookId", bookId)
      .put("ts", System.currentTimeMillis())
      .toString()
    synchronized(this) {
      pendingWidgetActionJson = json
    }
    return json
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    captureWidgetIntent(intent)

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

    val background = AndroidBackgroundBridge(this)
    bgBridge = background
    webView.addJavascriptInterface(background, "AndroidBackground")

    val importer = AndroidBookImporter(this, webView)
    bookImporter = importer
    webView.addJavascriptInterface(importer, "AndroidBookImporter")

    val widget = AndroidWidgetBridge(this)
    widgetBridge = widget
    webView.addJavascriptInterface(widget, "AndroidWidget")

    InkForgeForegroundService.onMediaAction = { action ->
      val safe = action.replace(Regex("[^a-z]"), "")
      webView.post {
        webView.evaluateJavascript(
          "window.__inkforgeMediaAction && window.__inkforgeMediaAction('$safe')",
          null
        )
      }
    }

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

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    val captured = captureWidgetIntent(intent)
    if (captured != null) {
      val quoted = JSONObject.quote(captured)
      mainWebView?.post {
        mainWebView?.evaluateJavascript(
          "(function(){ if (window.__inkforgeHandleWidgetAction) { window.__inkforgeHandleWidgetAction($quoted); return 'ok'; } return 'pending'; })()"
        ) { res ->
          if (res?.contains("ok") == true) {
            synchronized(this@MainActivity) {
              if (pendingWidgetActionJson == captured) {
                pendingWidgetActionJson = null
              }
            }
          }
        }
      }
    }
  }

  override fun onDestroy() {
    InkForgeForegroundService.onMediaAction = null
    ttsBridge?.shutdown()
    ttsBridge = null
    fileBridge?.cleanupAll()
    fileBridge = null
    bookImporter?.cleanupAll()
    bookImporter = null
    readerBridge = null
    bgBridge = null
    widgetBridge = null
    mainWebView = null
    super.onDestroy()
  }
}
