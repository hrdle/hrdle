package com.hrdle.companion.core

import org.json.JSONArray
import org.json.JSONObject

/** Something the person is to notice now. */
data class AlertAsk(val title: String?, val text: String) {
    companion object {
        const val MAX_TITLE = 100
        const val MAX_TEXT = 1000

        fun of(p: JSONObject): AlertAsk {
            val text = p.optString("text").trim()
            if (text.isEmpty() || text.length > MAX_TEXT) throw LanException("invalid", "a text is 1 to $MAX_TEXT characters")
            return AlertAsk(p.optString("title").trim().take(MAX_TITLE).ifEmpty { null }, text)
        }
    }
}

/** It is shown. [muted] is what keeps it from being noticed. */
data class AlertShown(val muted: List<Muted> = emptyList()) {
    /** [CHANNEL]: the person turned these notifications down in Android's settings. */
    enum class Muted { DND, SILENT, CHANNEL }

    fun toJson(): JSONObject = JSONObject().put("muted", JSONArray(muted.map { it.name.lowercase() }))
}

fun interface AlertProvider {
    /**
     * Shows it and returns once Android has it, within [timeoutMs]. Whether the
     * person allows alerts is decided here: a [LanException] says why not.
     */
    fun show(ask: AlertAsk, timeoutMs: Long): AlertShown
}
