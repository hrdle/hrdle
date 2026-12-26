package com.hrdle.companion.core

import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.Dns
import okhttp3.EventListener
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import java.io.IOException
import java.io.InterruptedIOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.SocketAddress
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

class HttpAsk(
    val method: String,
    val url: HttpUrl,
    val headers: List<Pair<String, String>>,
    val body: ByteArray?,
    val timeoutMs: Long,
    val insecure: Boolean,
) {
    val reads get() = method == "GET"

    companion object {
        private val OWNED = setOf(
            "host", "content-length", "transfer-encoding", "connection", "upgrade", "expect", "te", "trailer", "proxy-connection",
        )

        /** Checked here as well as on the server: this side is the one that decides. */
        fun of(
            method: String, url: String, headers: List<Pair<String, String>>, body: ByteArray?, timeoutMs: Long, insecure: Boolean,
        ): HttpAsk {
            fun refuse(why: String): Nothing = throw LanException("invalid", why)
            val parsed = url.toHttpUrlOrNull() ?: refuse("not an http(s) URL")
            if (parsed.username.isNotEmpty() || parsed.password.isNotEmpty()) refuse("the URL carries a login")
            if (!LanPolicy.isPrivate(parsed.host) && !LanPolicy.isLocalName(parsed.host)) {
                throw LanException("address-not-allowed", "only private IPv4 addresses and .local names are reached")
            }
            if (!Regex("[A-Z]{1,20}").matches(method) || method == "CONNECT" || method == "TRACE") refuse("method not allowed")
            if ((method == "GET" || method == "HEAD") && body != null) refuse("$method takes no body")
            if (headers.any { it.first.lowercase() in OWNED }) refuse("a header that cannot be set")
            runCatching { headers.forEach { Headers.headersOf(it.first, it.second) } }.onFailure { refuse("a malformed header") }
            if ((body?.size ?: 0) > 256 * 1024) refuse("the body is too large")
            return HttpAsk(method, parsed, headers, body, timeoutMs.coerceIn(100, 20_000), insecure)
        }
    }
}

class HttpAnswer(
    val status: Int, val statusText: String, val headers: List<Pair<String, String>>, val body: ByteArray, val truncated: Boolean,
)

/** Sends one request to one address that has already been checked, once. */
class HttpSender(private val lan: LanProvider, private val maxBody: Int = 4 * 1024 * 1024) {

    /** [onCall] is handed the call so that it can be cancelled. */
    fun send(ask: HttpAsk, ip: String, wifi: WifiLan, onCall: (Call) -> Unit = {}): HttpAnswer {
        var started = false
        val client = OkHttpClient.Builder()
            // The Wi-Fi's own proxy setting would hand the request to a third party.
            .proxy(Proxy.NO_PROXY)
            .dns(object : Dns {
                override fun lookup(hostname: String): List<InetAddress> = listOf(LanPolicy.address(ip, hostname))
            })
            .socketFactory(WifiSockets(lan, wifi, ip))
            // A socket kept from an earlier request would skip the route check.
            .connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS))
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .connectTimeout(ask.timeoutMs, TimeUnit.MILLISECONDS)
            .readTimeout(ask.timeoutMs, TimeUnit.MILLISECONDS)
            .writeTimeout(ask.timeoutMs, TimeUnit.MILLISECONDS)
            .callTimeout(ask.timeoutMs, TimeUnit.MILLISECONDS)
            .eventListener(object : EventListener() {
                override fun requestHeadersStart(call: Call) { started = true }
            })
            .apply { if (ask.insecure) acceptAnyCertificate(this) }
            .build()
        val request = Request.Builder()
            .url(ask.url)
            .headers(Headers.Builder().apply { ask.headers.forEach { add(it.first, it.second) } }.build())
            .method(ask.method, if (ask.method == "GET" || ask.method == "HEAD") null else OneShot(ask.body ?: ByteArray(0)))
            .build()
        val call = client.newCall(request)
        onCall(call)
        try {
            call.execute().use { response ->
                val source = response.body!!.source()
                val truncated = source.request(maxBody + 1L)
                val body = source.readByteArray(if (truncated) maxBody.toLong() else source.buffer.size)
                var room = 64 * 1024
                val headers = response.headers.toList().takeWhile { (n, v) -> room -= n.length + v.length; room >= 0 }
                return HttpAnswer(response.code, response.message, headers, body, truncated)
            }
        } catch (e: RouteException) {
            throw LanException("route-not-wifi", e.message!!)
        } catch (e: IOException) {
            val why = e.message ?: e.javaClass.simpleName
            if (started && !ask.reads) {
                throw LanException("unknown-outcome", "sent, but no complete answer came back ($why); the device may have carried it out")
            }
            throw when {
                started && e !is InterruptedIOException -> LanException("failed", why)
                e is InterruptedIOException -> LanException("timeout", "no answer from $ip in time")
                else -> LanException("connect-failed", "cannot connect to $ip:${ask.url.port}: $why")
            }
        } finally {
            client.dispatcher.executorService.shutdown()
        }
    }

    /** OkHttp repeats a request on some answers (503 with `Retry-After: 0`)
     *  unless its body can only be written once. */
    private class OneShot(private val bytes: ByteArray) : RequestBody() {
        override fun contentType(): MediaType? = null
        override fun contentLength() = bytes.size.toLong()
        override fun isOneShot() = true
        override fun writeTo(sink: BufferedSink) { sink.write(bytes) }
    }

    private fun acceptAnyCertificate(builder: OkHttpClient.Builder) {
        val trust = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), SecureRandom()) }
        builder.sslSocketFactory(context.socketFactory, trust).hostnameVerifier { _, _ -> true }
    }
}

/** Sockets that go to [ip] whatever they are told, that being the address that
 *  was checked, and refuse to carry a byte unless they left over Wi-Fi. */
class WifiSockets(private val lan: LanProvider, private val wifi: WifiLan, private val ip: String) : SocketFactory() {
    override fun createSocket(): Socket = object : Socket() {
        override fun connect(endpoint: SocketAddress?, timeout: Int) {
            runCatching { lan.prefer(this) }
            super.connect(InetSocketAddress(LanPolicy.address(ip), (endpoint as InetSocketAddress).port), timeout)
            checkRoute(this, wifi)
        }
    }

    fun connect(port: Int, timeoutMs: Int): Socket =
        createSocket().apply {
            try {
                connect(InetSocketAddress(LanPolicy.address(ip), port), timeoutMs)
            } catch (e: IOException) {
                close()
                throw e
            }
        }

    override fun createSocket(host: String?, port: Int): Socket = throw UnsupportedOperationException()
    override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int): Socket =
        throw UnsupportedOperationException()
    override fun createSocket(host: InetAddress?, port: Int): Socket = throw UnsupportedOperationException()
    override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int): Socket =
        throw UnsupportedOperationException()
}
