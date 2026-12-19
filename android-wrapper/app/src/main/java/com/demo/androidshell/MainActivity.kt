package com.demo.androidshell

import android.annotation.SuppressLint
import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.net.Inet4Address
import java.net.NetworkInterface

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private var controlServer: LocalControlServer? = null
    @Volatile private var latestStatusJson: String = """{"locked":true,"attackRunning":false}"""

    private val screenOffReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == Intent.ACTION_SCREEN_OFF) {
                triggerImmediateLock()
            }
        }
    }

    private fun triggerImmediateLock() {
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(
                    "if (window.lockDevice) { window.lockDevice(); }",
                    null
                )
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideSystemUI()

        webView = WebView(this)
        setContentView(webView)

        val settings: WebSettings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true

        webView.webViewClient = WebViewClient()
        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")
        webView.loadUrl("file:///android_asset/index.html")

        registerReceiver(screenOffReceiver, IntentFilter(Intent.ACTION_SCREEN_OFF))

        controlServer = LocalControlServer(
            port = 8080,
            onCommand = { cmd, body ->
                runOnUiThread {
                    when (cmd) {
                        "start" -> {
                            val delayMs = try {
                                if (!body.isNullOrEmpty()) JSONObject(body).optInt("delayMs", 30) else 30
                            } catch (_: Exception) { 30 }
                            webView.evaluateJavascript("if (window.startAttack) window.startAttack({delayMs: $delayMs});", null)
                        }
                        "stop" -> webView.evaluateJavascript("if (window.stopAttack) window.stopAttack();", null)
                        "lock" -> triggerImmediateLock()
                    }
                    refreshStatusCache()
                }
            },
            getStatusJson = {
                runOnUiThread { refreshStatusCache() }
                latestStatusJson
            }
        )
        controlServer?.start()
    }

    override fun onPause() {
        super.onPause()
        triggerImmediateLock()
    }

    override fun onResume() {
        super.onResume()
        triggerImmediateLock()
        hideSystemUI()
    }

    private fun refreshStatusCache() {
        webView.evaluateJavascript("(window.getAttackStatus ? JSON.stringify(window.getAttackStatus()) : '{}')") { raw ->
            if (!raw.isNullOrEmpty() && raw != "null") {
                val cleaned = raw.trim('"')
                    .replace("\\\"", "\"")
                    .replace("\\\\", "\\")
                if (cleaned.startsWith("{")) latestStatusJson = cleaned
            }
        }
    }

    private fun hideSystemUI() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            )
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemUI()
    }

    override fun onDestroy() {
        try { unregisterReceiver(screenOffReceiver) } catch (_: Exception) {}
        controlServer?.stop()
        super.onDestroy()
    }

    private fun getLocalIpAddress(): String {
        return try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val iface = interfaces.nextElement()
                val addresses = iface.inetAddresses
                while (addresses.hasMoreElements()) {
                    val addr = addresses.nextElement()
                    if (!addr.isLoopbackAddress && addr is Inet4Address) {
                        return addr.hostAddress ?: "Unavailable"
                    }
                }
            }
            "Unavailable"
        } catch (_: Exception) {
            "Unavailable"
        }
    }

    inner class AndroidBridge {
        @JavascriptInterface
        fun getStoredConfig(): String {
            val prefs = getSharedPreferences("android_shell_prefs", Context.MODE_PRIVATE)
            return prefs.getString("config_json", "") ?: ""
        }

        @JavascriptInterface
        fun setStoredConfig(json: String) {
            val prefs = getSharedPreferences("android_shell_prefs", Context.MODE_PRIVATE)
            prefs.edit().putString("config_json", json).apply()
        }

        @JavascriptInterface
        fun getDeviceInfo(): String {
            val obj = JSONObject()
            obj.put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}")
            obj.put("model", Build.MODEL)
            obj.put("androidVersion", Build.VERSION.RELEASE)
            obj.put("securityPatch", if (Build.VERSION.SDK_INT >= 23) Build.VERSION.SECURITY_PATCH else "Unknown")
            obj.put("buildNumber", Build.DISPLAY)
            obj.put("ipAddress", getLocalIpAddress())
            return obj.toString()
        }
    }
}
