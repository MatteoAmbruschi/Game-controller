package dev.swing.controller

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.EditText
import kotlin.random.Random

class MainActivity : Activity() {
    private lateinit var view: ControllerView
    private var engine: Engine? = null
    private val ui = Handler(Looper.getMainLooper())
    private val prefs by lazy { getSharedPreferences("swing", Context.MODE_PRIVATE) }

    private val refresh = object : Runnable {
        override fun run() {
            engine?.let { view.status = it.status(); view.invalidate() }
            ui.postDelayed(this, 200)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.attributes = window.attributes.apply {
            layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        view = ControllerView(this)
        view.onButtonsChanged = { mask, pressed ->
            engine?.buttons = mask
            if (pressed) engine?.vibrate(12, 90) // feedback tattile locale, immediato
        }
        view.onSettings = { showSettings() }
        setContentView(view)
    }

    private fun controllerId(): Int {
        var id = prefs.getInt("id", 0)
        if (id == 0) {
            id = Random.nextInt(1, Int.MAX_VALUE)
            prefs.edit().putInt("id", id).apply()
        }
        return id
    }

    override fun onResume() {
        super.onResume()
        hideSystemUi()
        val host = prefs.getString("host", "")?.trim().orEmpty().ifEmpty { null }
        engine = Engine(this, controllerId(), host).also { it.start() }
        ui.post(refresh)
    }

    override fun onPause() {
        super.onPause()
        ui.removeCallbacks(refresh)
        engine?.stop()
        engine = null
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemUi()
    }

    private fun hideSystemUi() {
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.let {
                it.hide(WindowInsets.Type.systemBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (android.view.View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or android.view.View.SYSTEM_UI_FLAG_FULLSCREEN
                or android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or android.view.View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or android.view.View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                or android.view.View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN)
        }
    }

    private fun showSettings() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            hint = "vuoto = ricerca automatica"
            setText(prefs.getString("host", ""))
        }
        AlertDialog.Builder(this)
            .setTitle("Indirizzo IP del PC")
            .setMessage("Lascia vuoto per trovarlo automaticamente sulla rete Wi-Fi.")
            .setView(input)
            .setPositiveButton("Salva") { _, _ ->
                prefs.edit().putString("host", input.text.toString().trim()).apply()
                engine?.stop()
                val host = input.text.toString().trim().ifEmpty { null }
                engine = Engine(this, controllerId(), host).also { it.start() }
            }
            .setNegativeButton("Annulla", null)
            .show()
    }
}
