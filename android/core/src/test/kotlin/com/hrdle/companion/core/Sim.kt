package com.hrdle.companion.core

import okhttp3.OkHttpClient
import okhttp3.Request
import java.net.Inet4Address
import java.net.NetworkInterface
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/**
 * The relay without a phone: `sim <https url> <password|-> <interface> <approve|deny|ignore>`.
 * The interface stands in for the Wi-Fi. For a development server only: it
 * checks no certificate, answers its own approvals and is at a made-up place.
 */
fun main(args: Array<String>) {
    val (server, password, name, answer) = args.toList()
    val nif = NetworkInterface.getByName(name)
    val own = nif.interfaceAddresses.first { it.address is Inet4Address }
    val wifi = WifiLan("sim", "sim", null, own.address.hostAddress!!, own.networkPrefixLength.toInt(), null, name)
    val lan = object : LanProvider {
        override fun current() = wifi
    }
    val trust = object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }
    val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), SecureRandom()) }
    val client = OkHttpClient.Builder().sslSocketFactory(tls.socketFactory, trust).hostnameVerifier { _, _ -> true }
        .pingInterval(45, TimeUnit.SECONDS).build()
    val paired = Pairing(5924, client).pair(server, password)
    println("paired with ${paired.serverUrl}")
    val approvals = Approvals()
    approvals.onChange = {
        approvals.pending().forEach {
            println("approval ${it.kind} ${it.target} (${it.ip}) ${it.body} -> $answer")
            if (answer != "ignore") approvals.answer(it.id, answer == "approve")
        }
    }
    val positions = PositionProvider { Position(12.5, -45.25, 8.5, System.currentTimeMillis()) }
    val began = System.currentTimeMillis() - 600_000
    val activities = ActivityProvider { _, accelMs ->
        ActivityReading(
            MovementHistory().plus(MovementChange(Movement.WALKING, began - 300_000)).plus(MovementChange(Movement.VEHICLE, began)),
            MovementGuess(Movement.VEHICLE, 90),
            if (accelMs > 0) Shaking.of(listOf(9.0, 10.0, 11.0), accelMs) else null,
        )
    }
    var state = SpeakerState(SpeakerState.Phase.IDLE, null, false, null, null, 50, false)
    val speaker = SpeakerProvider { ask, _ ->
        println("speaker $ask")
        when (ask) {
            is SpeakerAsk.Play -> {
                val url = SpeakerAsk.audioUrl(paired.serverUrl, ask.audio)
                val request = Request.Builder().url(url).header("Authorization", "Bearer ${paired.token}").build()
                client.newCall(request).execute().use {
                    println("audio ${it.code} ${it.header("Content-Type")} ${it.header("Content-Length")}, first ${it.body!!.source().readByteArray(4).size} bytes read")
                }
                state = state.copy(state = SpeakerState.Phase.PLAYING, title = ask.title, live = ask.live)
            }
            is SpeakerAsk.Volume -> state = state.copy(volume = ask.percent)
            SpeakerAsk.Pause -> state = state.copy(state = SpeakerState.Phase.PAUSED)
            SpeakerAsk.Resume -> state = state.copy(state = SpeakerState.Phase.PLAYING)
            SpeakerAsk.Stop -> state = state.copy(state = SpeakerState.Phase.IDLE, title = null, live = false)
            is SpeakerAsk.Say, SpeakerAsk.Status -> Unit
        }
        state
    }
    val alerts = AlertProvider { ask, _ ->
        println("alert $ask")
        AlertShown()
    }
    val relay = Relay(paired.serverUrl, paired.token, "sim", lan, activities, approvals, positions, speaker, alerts, client = client)
    relay.start()
    Thread.currentThread().join()
}
