package com.hrdle.companion.core

/** Where the phone is. [accuracy] is in meters, [at] when it was found (Unix ms), [speed] in m/s. */
data class Position(val latitude: Double, val longitude: Double, val accuracy: Double?, val at: Long, val speed: Double? = null)

fun interface PositionProvider {
    /**
     * Looks now, for as long as [timeoutMs], and blocks meanwhile. Whether the
     * person shares it is decided here: a [LanException] says why there is none.
     */
    fun find(timeoutMs: Long): Position
}
