package expo.modules.homeicon

import android.content.Intent
import android.graphics.BitmapFactory
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebView
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.functions.Queues

private fun findWebView(view: View): WebView? {
  if (view is WebView) return view
  if (view is ViewGroup) {
    for (index in 0 until view.childCount) {
      findWebView(view.getChildAt(index))?.let { return it }
    }
  }
  return null
}

class HomeIconModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HomeIcon")

    // Only the capture host is passed here. The separate login and playback
    // views must keep loading images, including the login QR code.
    AsyncFunction("setCaptureImagesBlocked") { hostTag: Int, blocked: Boolean ->
      val host = appContext.currentActivity?.findViewById<View>(hostTag)
      val webView = host?.let { findWebView(it) }
      if (webView == null) false else {
        webView.settings.blockNetworkImage = blocked
        true
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("clearCookies") {
      try {
        val cookieManager = CookieManager.getInstance()
        cookieManager.removeAllCookies(null)
        cookieManager.flush()
        true
      } catch (e: Exception) {
        false
      }
    }

    AsyncFunction("pinHomeShortcut") { name: String, base64: String ->
      val context = appContext.reactContext ?: appContext.currentActivity
      if (context == null) {
        false
      } else {
        val decoded = Base64.decode(base64, Base64.DEFAULT)
        val bitmap = if (decoded.isEmpty()) null else BitmapFactory.decodeByteArray(decoded, 0, decoded.size)
        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
        if (bitmap == null || launchIntent == null) {
          false
        } else {
          launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          val label = if (name.isBlank()) "MyLike" else name
          val icon = IconCompat.createWithBitmap(bitmap)
          val shortcut = ShortcutInfoCompat.Builder(context, "mylike_custom_" + System.currentTimeMillis())
            .setShortLabel(label)
            .setLongLabel(label)
            .setIcon(icon)
            .setIntent(launchIntent)
            .build()
          ShortcutManagerCompat.requestPinShortcut(context, shortcut, null)
        }
      }
    }
  }
}
