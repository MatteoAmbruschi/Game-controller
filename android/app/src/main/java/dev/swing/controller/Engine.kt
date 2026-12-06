package dev.swing.controller

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.sqrt

/**
 * Motore del controller: legge i sensori alla massima frequenza, invia i campioni via UDP
 * (ogni pacchetto contiene anche i 2 campioni precedenti come ridondanza), riceve dal PC
 * benvenuto/ping/vibrazione/testi. Vedi protocol/PROTOCOL.md.
 */
class Engine(private val ctx: Context, private val controllerId: Int, private val manualHost: String?) :
    SensorEventListener {

    class Status(
        val connected: Boolean,
        val server: String,
        val player: Int,
        val color: Int,
        val rateHz: Int,
        val rttMs: Float,
        val text: String,
    )

    companion object {
        const val UDP_PORT = 47800
        private const val HEADER = 12
        private const val SAMPLE = 48
        private const val T_HELLO = 0x01
        private const val T_SENS = 0x02
        private const val T_PONG = 0x04
        private const val T_WELCOME = 0x10
        private const val T_PING = 0x11
        private const val T_RUMBLE = 0x12
        private const val T_TEXT = 0x13
        private const val T_RUMBLE_FX = 0x14
        private const val TIMEOUT_MS = 3000L
        /** capacità annunciate nell'HELLO: bit 0 = effetti di vibrazione */
        private const val CAPS = 1
        /** deve coincidere con versionCode in app/build.gradle.kts */
        const val APP_VERSION = 3
    }

    @Volatile var buttons: Int = 0

    private val sm = ctx.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val vibrator = ctx.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
    private val wifi = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    private var wifiLock: WifiManager.WifiLock? = null

    private var sensorThread: HandlerThread? = null
    private var recvThread: Thread? = null
    private var helloThread: Thread? = null
    @Volatile private var running = false
    @Volatile private var generation = 0

    private lateinit var socket: DatagramSocket
    @Volatile private var target: InetAddress? = null
    @Volatile private var lastWelcome = 0L
    @Volatile private var player = -1
    @Volatile private var color = 0xFF888888.toInt()
    @Volatile private var rttMs = 0f
    @Volatile private var hint = ""
    @Volatile private var rateHz = 0
    private var outSeq = 0

    // Stato sensori (solo dal thread sensori)
    private val quat = floatArrayOf(0f, 0f, 0f, 1f)
    private val accel = floatArrayOf(0f, 0f, 9.81f)
    private val ringT = LongArray(3)
    private val ring = Array(3) { FloatArray(10) }
    private var ringCount = 0
    private var ringHead = 0
    private var sampleSeq = 0
    private var rateCount = 0
    private var rateT0 = 0L
    private val sensBuf = ByteBuffer.allocate(HEADER + 4 + 3 * SAMPLE).order(ByteOrder.LITTLE_ENDIAN)
    private val sensPacket = DatagramPacket(sensBuf.array(), sensBuf.capacity())
    private var gyroMax = 34.9f

    fun status() = Status(
        connected = isConnected(),
        server = target?.hostAddress ?: (manualHost ?: "ricerca…"),
        player = player, color = color, rateHz = rateHz, rttMs = rttMs, text = hint,
    )

    private fun isConnected() = target != null && SystemClock.elapsedRealtime() - lastWelcome < TIMEOUT_MS

    fun start() {
        if (running) return
        running = true
        val gen = ++generation
        socket = DatagramSocket()
        socket.soTimeout = 500
        socket.broadcast = true
        // DSCP EF (46) -> coda WMM "voice" sul Wi-Fi: priorità massima, meno latenza
        try { socket.trafficClass = 0xB8 } catch (_: Exception) {}
        try { socket.sendBufferSize = 64 * 1024 } catch (_: Exception) {}

        wifiLock = wifi.createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "swing:lowlatency").apply {
            setReferenceCounted(false); acquire()
        }

        val st = HandlerThread("sensors", Process.THREAD_PRIORITY_URGENT_DISPLAY).also { it.start() }
        sensorThread = st
        val h = Handler(st.looper)
        val gyro = sm.getDefaultSensor(Sensor.TYPE_GYROSCOPE)
        gyro?.let { gyroMax = it.maximumRange }
        sm.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR)?.let {
            sm.registerListener(this, it, SensorManager.SENSOR_DELAY_FASTEST, h)
        }
        sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)?.let {
            sm.registerListener(this, it, SensorManager.SENSOR_DELAY_FASTEST, h)
        }
        gyro?.let { sm.registerListener(this, it, SensorManager.SENSOR_DELAY_FASTEST, h) }

        recvThread = Thread({ recvLoop(gen, socket) }, "udp-recv").apply {
            priority = Thread.MAX_PRIORITY; isDaemon = true; start()
        }
        helloThread = Thread({ helloLoop(gen) }, "udp-hello").apply { isDaemon = true; start() }
    }

    fun stop() {
        if (!running) return
        running = false
        generation++
        helloThread?.interrupt()
        sm.unregisterListener(this)
        sensorThread?.quitSafely()
        sensorThread = null
        try { socket.close() } catch (_: Exception) {}
        recvThread = null; helloThread = null
        wifiLock?.release(); wifiLock = null
    }

    // ------------------------------------------------------------------ sensori

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    override fun onSensorChanged(e: SensorEvent) {
        when (e.sensor.type) {
            Sensor.TYPE_GAME_ROTATION_VECTOR -> {
                val x = e.values[0]; val y = e.values[1]; val z = e.values[2]
                val w = if (e.values.size >= 4) e.values[3] else sqrt(maxOf(0f, 1f - x * x - y * y - z * z))
                quat[0] = x; quat[1] = y; quat[2] = z; quat[3] = w
            }
            Sensor.TYPE_ACCELEROMETER -> {
                accel[0] = e.values[0]; accel[1] = e.values[1]; accel[2] = e.values[2]
            }
            Sensor.TYPE_GYROSCOPE -> onGyro(e)
        }
    }

    private fun onGyro(e: SensorEvent) {
        // Un campione per ogni evento del giroscopio (il sensore più veloce)
        val i = ringHead
        ringT[i] = e.timestamp
        val s = ring[i]
        s[0] = quat[0]; s[1] = quat[1]; s[2] = quat[2]; s[3] = quat[3]
        s[4] = e.values[0]; s[5] = e.values[1]; s[6] = e.values[2]
        s[7] = accel[0]; s[8] = accel[1]; s[9] = accel[2]
        ringHead = (ringHead + 1) % 3
        if (ringCount < 3) ringCount++
        val seq = sampleSeq++

        val now = SystemClock.elapsedRealtime()
        rateCount++
        if (now - rateT0 >= 1000) { rateHz = (rateCount * 1000 / (now - rateT0)).toInt(); rateCount = 0; rateT0 = now }

        val t = target ?: return
        if (!isConnected()) return
        val b = sensBuf
        b.clear()
        putHeader(b, T_SENS, seq)
        b.putShort(buttons.toShort())
        b.put(ringCount.toByte())
        b.put(0)
        // dal più vecchio al più recente
        for (k in ringCount - 1 downTo 0) {
            val idx = ((ringHead - 1 - k) % 3 + 3) % 3
            b.putLong(ringT[idx])
            val v = ring[idx]
            for (j in 0 until 10) b.putFloat(v[j])
        }
        sensPacket.address = t
        sensPacket.port = UDP_PORT
        sensPacket.length = b.position()
        try { socket.send(sensPacket) } catch (_: Exception) {}
    }

    private fun putHeader(b: ByteBuffer, type: Int, seq: Int) {
        b.put(0x53).put(0x57).put(1).put(type.toByte())
        b.putInt(controllerId)
        b.putInt(seq)
    }

    // ------------------------------------------------------------------ rete

    private fun broadcastAddresses(): List<InetAddress> {
        val out = mutableListOf<InetAddress>()
        try {
            @Suppress("DEPRECATION")
            val d = wifi.dhcpInfo
            if (d != null && d.ipAddress != 0) {
                val mask = if (d.netmask != 0) d.netmask else 0x00FFFFFF
                val bc = (d.ipAddress and mask) or mask.inv()
                val bytes = byteArrayOf(
                    (bc and 0xFF).toByte(), (bc shr 8 and 0xFF).toByte(),
                    (bc shr 16 and 0xFF).toByte(), (bc shr 24 and 0xFF).toByte(),
                )
                out.add(InetAddress.getByAddress(bytes))
            }
        } catch (_: Exception) {}
        try { out.add(InetAddress.getByName("255.255.255.255")) } catch (_: Exception) {}
        return out
    }

    private fun helloLoop(gen: Int) {
        val name = (Build.MANUFACTURER + " " + Build.MODEL).take(40).toByteArray(Charsets.UTF_8)
        val buf = ByteBuffer.allocate(HEADER + 5 + name.size + 3).order(ByteOrder.LITTLE_ENDIAN)
        var manualAddr: InetAddress? = null
        while (running && gen == generation) {
            buf.clear()
            putHeader(buf, T_HELLO, outSeq++)
            buf.putFloat(gyroMax)
            buf.put(name.size.toByte())
            buf.put(name)
            buf.put(CAPS.toByte())
            buf.putShort(APP_VERSION.toShort())
            val dests: List<InetAddress> = when {
                manualHost != null -> {
                    if (manualAddr == null) manualAddr = try { InetAddress.getByName(manualHost) } catch (_: Exception) { null }
                    listOfNotNull(manualAddr)
                }
                isConnected() -> listOf(target!!)
                else -> broadcastAddresses()
            }
            for (d in dests) {
                try { socket.send(DatagramPacket(buf.array(), buf.position(), d, UDP_PORT)) } catch (_: Exception) {}
            }
            if (!isConnected()) player = -1
            try { Thread.sleep(if (isConnected()) 1000 else 500) } catch (_: InterruptedException) { break }
        }
    }

    private fun recvLoop(gen: Int, socket: DatagramSocket) {
        val buf = ByteArray(1500)
        val pkt = DatagramPacket(buf, buf.size)
        val pong = ByteBuffer.allocate(HEADER + 16).order(ByteOrder.LITTLE_ENDIAN)
        while (running && gen == generation) {
            try {
                pkt.length = buf.size
                socket.receive(pkt)
            } catch (_: SocketTimeoutException) {
                continue
            } catch (_: Exception) {
                if (socket.isClosed) break else continue
            }
            if (pkt.length < HEADER || buf[0] != 0x53.toByte() || buf[1] != 0x57.toByte()) continue
            val bb = ByteBuffer.wrap(buf, 0, pkt.length).order(ByteOrder.LITTLE_ENDIAN)
            val type = buf[3].toInt() and 0xFF
            if (bb.getInt(4) != controllerId) continue
            when (type) {
                T_PING -> {
                    // Risposta immediata: eco del tempo del server + clock sensori del telefono
                    val serverMs = bb.getDouble(HEADER)
                    pong.clear()
                    putHeader(pong, T_PONG, outSeq++)
                    pong.putDouble(serverMs)
                    pong.putLong(SystemClock.elapsedRealtimeNanos())
                    try { socket.send(DatagramPacket(pong.array(), pong.position(), pkt.address, UDP_PORT)) } catch (_: Exception) {}
                }
                T_WELCOME -> {
                    if (pkt.length >= HEADER + 6) {
                        player = buf[HEADER].toInt() and 0xFF
                        color = (0xFF shl 24) or ((buf[HEADER + 1].toInt() and 0xFF) shl 16) or
                            ((buf[HEADER + 2].toInt() and 0xFF) shl 8) or (buf[HEADER + 3].toInt() and 0xFF)
                        rttMs = (bb.getShort(HEADER + 4).toInt() and 0xFFFF) / 10f
                    }
                    target = pkt.address
                    lastWelcome = SystemClock.elapsedRealtime()
                }
                T_RUMBLE -> {
                    val ms = (bb.getShort(HEADER).toInt() and 0xFFFF).toLong()
                    val amp = buf[HEADER + 2].toInt() and 0xFF
                    vibrate(ms, amp)
                }
                T_RUMBLE_FX -> {
                    if (pkt.length >= HEADER + 2) fx(buf[HEADER].toInt() and 0xFF, (buf[HEADER + 1].toInt() and 0xFF) / 255f)
                }
                T_TEXT -> {
                    val len = buf[HEADER].toInt() and 0xFF
                    hint = String(buf, HEADER + 1, minOf(len, pkt.length - HEADER - 1), Charsets.UTF_8)
                }
            }
        }
    }

    /**
     * Effetti di vibrazione: forme d'onda (durate ms, ampiezze 0-255) scalate dall'intensità k (0..1).
     * Per "pronto" e "tocca a te" si usano gli effetti predefiniti di Android, più secchi.
     */
    fun fx(effect: Int, k: Float) {
        if (!vibrator.hasVibrator()) return
        val kk = k.coerceIn(0.05f, 1f)
        fun amp(v: Int) = (v * (0.35f + 0.65f * kk)).toInt().coerceIn(1, 255)
        val e: VibrationEffect = when (effect) {
            1 -> VibrationEffect.createPredefined(VibrationEffect.EFFECT_CLICK)
            6 -> VibrationEffect.createPredefined(VibrationEffect.EFFECT_DOUBLE_CLICK)
            2 -> { // impatto: colpo pieno e coda che si smorza, più lunga se il colpo è forte
                val tail = (30 + 70 * kk).toLong()
                VibrationEffect.createWaveform(longArrayOf(16, 22, tail, tail), intArrayOf(amp(255), amp(190), amp(110), amp(45)), -1)
            }
            3 -> VibrationEffect.createWaveform(longArrayOf(12, 10, 28), intArrayOf(255, 0, amp(150)), -1)
            4 -> VibrationEffect.createWaveform(longArrayOf(90, 80, 150), intArrayOf(amp(200), 0, amp(200)), -1)
            5 -> VibrationEffect.createWaveform(longArrayOf(60, 60, 60, 60, 160), intArrayOf(amp(90), 0, amp(170), 0, amp(255)), -1)
            else -> return
        }
        try { vibrator.vibrate(e) } catch (_: Exception) {}
    }

    fun vibrate(ms: Long, amp: Int) {
        if (!vibrator.hasVibrator()) return
        val a = if (vibrator.hasAmplitudeControl()) amp.coerceIn(1, 255) else VibrationEffect.DEFAULT_AMPLITUDE
        vibrator.vibrate(VibrationEffect.createOneShot(ms.coerceAtLeast(1), a))
    }
}
