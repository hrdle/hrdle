package com.hrdle.companion.core

import org.json.JSONObject

/** What the server may ask of the phone's speaker. */
sealed interface SpeakerAsk {
    /** [audio] is an id on the paired server, so nothing else can be opened. */
    data class Play(val audio: String, val title: String, val live: Boolean) : SpeakerAsk
    data class Say(val text: String, val lang: String?) : SpeakerAsk
    data class Volume(val percent: Int) : SpeakerAsk
    data object Pause : SpeakerAsk
    data object Resume : SpeakerAsk
    data object Stop : SpeakerAsk
    data object Status : SpeakerAsk

    companion object {
        const val MAX_TEXT = 4000
        private val ID = Regex("[0-9a-f-]{36}")

        fun of(p: JSONObject): SpeakerAsk = when (val action = p.optString("action")) {
            "play" -> {
                val audio = p.optString("audio")
                if (!ID.matches(audio)) throw LanException("invalid", "not an audio id")
                Play(audio, visible(p.optString("title")).take(200), p.optBoolean("live"))
            }
            "say" -> {
                val text = p.optString("text").trim()
                if (text.isEmpty() || text.length > MAX_TEXT) throw LanException("invalid", "a text is 1 to $MAX_TEXT characters")
                Say(text, if (p.isNull("lang")) null else p.getString("lang"))
            }
            "volume" -> Volume(p.getInt("percent").coerceIn(0, 100))
            "pause" -> Pause
            "resume" -> Resume
            "stop" -> Stop
            "status" -> Status
            else -> throw LanException("invalid", "this app does not know speaker $action")
        }

        fun audioUrl(serverUrl: String, audio: String) = "${serverUrl.trimEnd('/')}/ws/lan/audio/$audio"
    }
}

data class SpeakerState(
    val state: Phase,
    val title: String?,
    val live: Boolean,
    val positionMs: Long?,
    val durationMs: Long?,
    val volume: Int,
    val speaking: Boolean,
    /** Why the last thing played ended early. */
    val error: String? = null,
) {
    /** [WAITING]: a call, another app or speech has the sound for now. */
    enum class Phase { IDLE, LOADING, PLAYING, WAITING, PAUSED }

    fun toJson(): JSONObject {
        val o = JSONObject().put("state", state.name.lowercase()).put("title", title ?: JSONObject.NULL).put("live", live)
            .put("volume", volume).put("speaking", speaking)
        positionMs?.let { o.put("positionMs", it) }
        durationMs?.let { o.put("durationMs", it) }
        error?.let { o.put("error", it) }
        return o
    }
}

fun interface SpeakerProvider {
    /**
     * Carries it out and blocks until it has, for as long as [timeoutMs]. Whether
     * the person allows sound is decided here: a [LanException] says why not.
     */
    fun handle(ask: SpeakerAsk, timeoutMs: Long): SpeakerState
}
