package dev.swing.controller

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.view.MotionEvent
import android.view.View

/**
 * Pad del controller disegnato a mano: un grande pulsante A (lo tieni premuto durante lo swing),
 * B, croce direzionale, + e -. Multi-touch: la maschera dei pulsanti viene ricalcolata
 * da tutte le dita presenti, quindi si può anche scivolare da un pulsante all'altro.
 */
@SuppressLint("ViewConstructor")
class ControllerView(ctx: Context) : View(ctx) {
    companion object {
        const val A = 1; const val B = 2; const val UP = 4; const val DOWN = 8
        const val LEFT = 16; const val RIGHT = 32; const val PLUS = 64; const val MINUS = 128
        private const val SETTINGS = 1 shl 15
    }

    private class Btn(val mask: Int, val label: String, val round: Boolean = false) { val r = RectF() }

    private val btns = listOf(
        Btn(A, "A", true), Btn(B, "B"),
        Btn(UP, "▲"), Btn(DOWN, "▼"), Btn(LEFT, "◀"), Btn(RIGHT, "▶"),
        Btn(PLUS, "+"), Btn(MINUS, "−"), Btn(SETTINGS, "⚙"),
    )

    var status: Engine.Status? = null
    var onButtonsChanged: ((mask: Int, pressed: Boolean) -> Unit)? = null
    var onSettings: (() -> Unit)? = null
    private var mask = 0

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; textAlign = Paint.Align.CENTER }
    private val small = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(200, 200, 200); textAlign = Paint.Align.LEFT }
    private val hintPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; textAlign = Paint.Align.CENTER }

    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
        val W = w.toFloat(); val H = h.toFloat()
        val pad = W * 0.04f
        fun b(m: Int) = btns.first { it.mask == m }.r
        // barra stato: 0..0.09H, testo suggerimento: 0.09..0.17H
        b(SETTINGS).set(W - W * 0.16f, 0f, W, H * 0.08f)
        // croce + / -  : 0.18H .. 0.40H
        val top = H * 0.18f; val dh = H * 0.22f
        val cs = minOf(dh / 3f, W * 0.16f)
        val cx = pad + cs * 1.5f; val cy = top + dh / 2
        b(UP).set(cx - cs / 2, cy - cs * 1.5f, cx + cs / 2, cy - cs / 2)
        b(DOWN).set(cx - cs / 2, cy + cs / 2, cx + cs / 2, cy + cs * 1.5f)
        b(LEFT).set(cx - cs * 1.5f, cy - cs / 2, cx - cs / 2, cy + cs / 2)
        b(RIGHT).set(cx + cs / 2, cy - cs / 2, cx + cs * 1.5f, cy + cs / 2)
        val px = W - pad - cs * 1.2f
        b(PLUS).set(px - cs * 0.6f, cy - cs * 1.3f, px + cs * 0.6f, cy - cs * 0.1f)
        b(MINUS).set(px - cs * 0.6f, cy + cs * 0.1f, px + cs * 0.6f, cy + cs * 1.3f)
        // A: grande cerchio 0.42H .. 0.80H
        val aTop = H * 0.42f; val aH = H * 0.38f
        val ar = minOf(aH, W - 2 * pad) / 2f
        b(A).set(W / 2 - ar, aTop + aH / 2 - ar, W / 2 + ar, aTop + aH / 2 + ar)
        // B: pillola in basso
        b(B).set(pad * 2, H * 0.83f, W - pad * 2, H * 0.96f)
        text.textSize = H * 0.035f
        small.textSize = H * 0.022f
        hintPaint.textSize = H * 0.028f
        stroke.strokeWidth = W * 0.008f
    }

    override fun onDraw(c: Canvas) {
        val st = status
        val pc = if (st != null && st.connected && st.player >= 0) st.color else Color.rgb(120, 120, 120)
        c.drawColor(Color.rgb(18, 20, 24))
        // barra stato
        fill.color = Color.rgb(30, 33, 40)
        c.drawRect(0f, 0f, width.toFloat(), height * 0.08f, fill)
        fill.color = pc
        c.drawCircle(width * 0.06f, height * 0.04f, height * 0.012f, fill)
        val line1 = when {
            st == null -> "Avvio…"
            st.connected && st.player >= 0 -> "Giocatore ${st.player + 1}  ·  ${st.server}"
            else -> "Ricerca del PC… (${st.server})"
        }
        val line2 = if (st != null) "${st.rateHz} Hz  ·  RTT ${"%.1f".format(st.rttMs)} ms" else ""
        c.drawText(line1, width * 0.10f, height * 0.035f, small)
        c.drawText(line2, width * 0.10f, height * 0.065f, small)
        // suggerimento dal gioco
        st?.text?.takeIf { it.isNotEmpty() }?.let { drawWrapped(c, it, width / 2f, height * 0.115f) }

        for (b in btns) {
            val down = (mask and b.mask) != 0
            when (b.mask) {
                SETTINGS -> { text.textSize = height * 0.03f; c.drawText(b.label, b.r.centerX(), b.r.centerY() + height * 0.011f, text); continue }
                A -> {
                    fill.color = if (down) lighten(pc, 0.35f) else darken(pc, 0.55f)
                    c.drawOval(b.r, fill)
                    stroke.color = pc
                    c.drawOval(b.r, stroke)
                    text.textSize = b.r.height() * 0.3f
                    c.drawText("A", b.r.centerX(), b.r.centerY() + text.textSize * 0.35f, text)
                    text.textSize = height * 0.02f
                    c.drawText("conferma · tienilo per accelerare il volo", b.r.centerX(), b.r.bottom - b.r.height() * 0.16f, text)
                    continue
                }
            }
            fill.color = if (down) Color.rgb(90, 96, 110) else Color.rgb(44, 48, 58)
            val rad = minOf(b.r.width(), b.r.height()) * 0.25f
            c.drawRoundRect(b.r, rad, rad, fill)
            text.textSize = b.r.height() * 0.42f
            c.drawText(b.label, b.r.centerX(), b.r.centerY() + text.textSize * 0.35f, text)
        }
    }

    private fun drawWrapped(c: Canvas, s: String, x: Float, y: Float) {
        val maxW = width * 0.92f
        val words = s.split(' ')
        val lines = mutableListOf<String>()
        var cur = ""
        for (w in words) {
            val t = if (cur.isEmpty()) w else "$cur $w"
            if (hintPaint.measureText(t) > maxW && cur.isNotEmpty()) { lines.add(cur); cur = w } else cur = t
        }
        if (cur.isNotEmpty()) lines.add(cur)
        var yy = y - (lines.size - 1) * hintPaint.textSize * 0.6f
        for (l in lines.take(2)) { c.drawText(l, x, yy, hintPaint); yy += hintPaint.textSize * 1.2f }
    }

    private fun darken(c: Int, f: Float) = Color.rgb((Color.red(c) * f).toInt(), (Color.green(c) * f).toInt(), (Color.blue(c) * f).toInt())
    private fun lighten(c: Int, f: Float) = Color.rgb(
        (Color.red(c) + (255 - Color.red(c)) * f).toInt(), (Color.green(c) + (255 - Color.green(c)) * f).toInt(),
        (Color.blue(c) + (255 - Color.blue(c)) * f).toInt(),
    )

    private fun hit(x: Float, y: Float): Int {
        for (b in btns) {
            if (b.round) {
                val dx = x - b.r.centerX(); val dy = y - b.r.centerY(); val r = b.r.width() / 2 * 1.08f
                if (dx * dx + dy * dy <= r * r) return b.mask
            } else if (b.r.contains(x, y)) return b.mask
        }
        return 0
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        var m = 0
        val action = e.actionMasked
        for (i in 0 until e.pointerCount) {
            val up = (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) ||
                (action == MotionEvent.ACTION_POINTER_UP && i == e.actionIndex)
            if (!up) m = m or hit(e.getX(i), e.getY(i))
        }
        if (m and SETTINGS != 0 && mask and SETTINGS == 0) onSettings?.invoke()
        if (m != mask) {
            val pressed = (m and mask.inv()) and SETTINGS.inv() != 0
            mask = m
            onButtonsChanged?.invoke(m and SETTINGS.inv(), pressed)
            invalidate()
        }
        return true
    }
}
