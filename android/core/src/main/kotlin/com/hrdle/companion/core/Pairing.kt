package com.hrdle.companion.core

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** [key] picks the sentence the screen shows. */
class PairingException(val key: String, detail: String = key) : Exception(detail)

/** Turns an address and a password into a token of this app's own. The password
 *  is used once and kept nowhere. */
class Pairing(
    private val defaultPort: Int,
    private val client: OkHttpClient = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).followRedirects(false).build(),
) {
    data class Result(val serverUrl: String, val token: String)

    fun pair(address: String, password: String): Result {
        val base = find(address.trim())
        val required = JSONObject(call(Request.Builder().url("$base/api/auth/required").build())).optBoolean("required")
        val login = if (required) {
            val body = JSONObject().put("password", password).toString().toRequestBody(JSON)
            JSONObject(call(Request.Builder().url("$base/api/auth/login").post(body).build())).getString("token")
        } else null
        val request = Request.Builder().url("$base/api/lan/pair").post(ByteArray(0).toRequestBody())
        if (login != null) request.header("Authorization", "Bearer $login")
        return Result(base, JSONObject(call(request.build())).getString("token"))
    }

    /** `91.210.90`, a Tailscale address, or the full https URL. */
    internal fun find(address: String): String {
        if (address.startsWith("https://")) {
            val url = address.toHttpUrlOrNull() ?: throw PairingException("address")
            return "https://${url.host}:${url.port}"
        }
        val ip = tailscaleIp(address) ?: throw PairingException("address")
        // The certificate is for a name, so the name is asked for first, in
        // plaintext inside the tailnet. Only a tailnet name is believed.
        val said = JSONObject(call(Request.Builder().url("http://$ip:${defaultPort + 1}/whoami").build())).optString("url")
        val url = said.toHttpUrlOrNull()
        if (url == null || !url.isHttps || !url.host.endsWith(".ts.net")) throw PairingException("address")
        return "https://${url.host}:${url.port}"
    }

    private fun call(request: Request): String {
        val response = try {
            client.newCall(request).execute()
        } catch (e: java.io.IOException) {
            throw PairingException("unreachable", e.message ?: "unreachable")
        }
        response.use {
            if (it.code == 401) throw PairingException("password")
            if (it.code == 404) throw PairingException("old-server")
            if (!it.isSuccessful) throw PairingException("unreachable", "HTTP ${it.code}")
            return it.body!!.string()
        }
    }

    companion object {
        private val JSON = "application/json".toMediaType()

        fun tailscaleIp(typed: String): String? {
            val ip = if (Regex("""\d+\.\d+\.\d+""").matches(typed)) "100.$typed" else typed
            val (a, b) = LanPolicy.octets(ip) ?: return null
            return ip.takeIf { a == 100 && b in 64..127 }
        }
    }
}
