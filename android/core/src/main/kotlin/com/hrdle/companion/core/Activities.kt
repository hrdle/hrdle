package com.hrdle.companion.core

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.sqrt

/** How the person is moving, by the name the server knows it under. */
enum class Movement(val key: String) {
    STILL("still"),
    WALKING("walking"),
    RUNNING("running"),
    CYCLING("cycling"),
    VEHICLE("vehicle"),

    /** On foot, walking or running not told apart. */
    ON_FOOT("on-foot"),
    UNKNOWN("unknown"),
    ;

    companion object {
        fun of(key: String): Movement = entries.firstOrNull { it.key == key } ?: UNKNOWN
    }
}

/** [at] is when it began (Unix ms). */
data class MovementChange(val movement: Movement, val at: Long)

/** A guess made now. [confidence] is in percent. */
data class MovementGuess(val movement: Movement, val confidence: Int)

/**
 * The changes Android reported, oldest first, and whether the last of them
 * still holds: nothing is known past a time when nobody was listening.
 */
data class MovementHistory(val changes: List<MovementChange> = emptyList(), val holds: Boolean = false) {
    val current: MovementChange? get() = changes.lastOrNull()?.takeIf { holds }

    /** Android may repeat the current movement on registering, and report late. */
    fun plus(change: MovementChange): MovementHistory {
        val last = changes.lastOrNull()
        if (last != null && change.at < last.at) return this
        if (change.movement == current?.movement) return this
        return MovementHistory((changes + change).takeLast(KEPT), holds = true)
    }

    fun interrupted(): MovementHistory = copy(holds = false)

    fun toJson(): JSONObject = JSONObject().put("holds", holds).put("changes", changesJson(changes))

    companion object {
        const val KEPT = 50

        fun of(json: String?): MovementHistory = runCatching {
            val o = JSONObject(json!!)
            val rows = o.getJSONArray("changes")
            MovementHistory(
                (0 until rows.length()).map { rows.getJSONObject(it) }
                    .map { MovementChange(Movement.of(it.getString("activity")), it.getLong("at")) },
                o.getBoolean("holds"),
            )
        }.getOrDefault(MovementHistory())
    }
}

private fun changesJson(changes: List<MovementChange>) = JSONArray().apply {
    changes.forEach { put(JSONObject().put("activity", it.movement.key).put("at", it.at)) }
}

/** How hard the phone was shaken, in m/s2, with gravity (the mean) taken off. */
data class Shaking(val samples: Int, val durationMs: Long, val mean: Double, val rms: Double, val peak: Double) {
    companion object {
        /** [magnitudes] are the lengths of the acceleration, whichever way the phone lies. */
        fun of(magnitudes: List<Double>, durationMs: Long): Shaking {
            if (magnitudes.isEmpty()) throw LanException("failed", "the accelerometer gave nothing")
            val mean = magnitudes.average()
            val off = magnitudes.map { it - mean }
            return Shaking(magnitudes.size, durationMs, mean, sqrt(off.sumOf { it * it } / off.size), off.maxOf { abs(it) })
        }
    }
}

/** [missing] says why there is no movement when only the accelerometer could be read. */
data class ActivityReading(
    val history: MovementHistory,
    val guess: MovementGuess?,
    val shaking: Shaking? = null,
    val missing: String? = null,
) {
    fun toJson(): JSONObject {
        val o = JSONObject().put("changes", changesJson(history.changes))
        history.current?.let { o.put("current", JSONObject().put("activity", it.movement.key).put("since", it.at)) }
        guess?.let { o.put("guess", JSONObject().put("activity", it.movement.key).put("confidence", it.confidence)) }
        shaking?.let {
            o.put(
                "accel",
                JSONObject().put("samples", it.samples).put("durationMs", it.durationMs)
                    .put("mean", it.mean).put("rms", it.rms).put("peak", it.peak),
            )
        }
        missing?.let { o.put("missing", it) }
        return o
    }
}

fun interface ActivityProvider {
    /**
     * Blocks for up to the longer of [timeoutMs], which a fresh guess gets, and
     * [accelMs], for which the accelerometer is read (0: not at all). Whether the
     * person shares it is decided here: a [LanException] says why there is none.
     */
    fun read(timeoutMs: Long, accelMs: Long): ActivityReading
}
