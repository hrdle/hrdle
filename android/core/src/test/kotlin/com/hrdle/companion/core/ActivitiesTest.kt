package com.hrdle.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ActivitiesTest {
    private fun at(movement: Movement, at: Long) = MovementChange(movement, at)

    @Test
    fun `a movement lasts from its first report`() {
        val h = MovementHistory().plus(at(Movement.WALKING, 10)).plus(at(Movement.WALKING, 20))
        assertEquals(at(Movement.WALKING, 10), h.current)
        assertEquals(1, h.changes.size)
    }

    @Test
    fun `a report older than the last changes nothing`() {
        val h = MovementHistory().plus(at(Movement.WALKING, 10)).plus(at(Movement.VEHICLE, 5))
        assertEquals(at(Movement.WALKING, 10), h.current)
    }

    @Test
    fun `after an interruption nothing is current until the next report, the same movement included`() {
        val h = MovementHistory().plus(at(Movement.STILL, 10)).interrupted()
        assertNull(h.current)
        assertEquals(at(Movement.STILL, 90), h.plus(at(Movement.STILL, 90)).current)
        assertEquals(2, h.plus(at(Movement.STILL, 90)).changes.size)
    }

    @Test
    fun `keeps the last of many changes`() {
        var h = MovementHistory()
        for (i in 1L..120) h = h.plus(at(if (i % 2 == 0L) Movement.STILL else Movement.WALKING, i))
        assertEquals(MovementHistory.KEPT, h.changes.size)
        assertEquals(120L, h.current?.at)
    }

    @Test
    fun `is read back as it was stored, and unreadable text is an empty one`() {
        val h = MovementHistory().plus(at(Movement.CYCLING, 10)).plus(at(Movement.RUNNING, 20))
        assertEquals(h, MovementHistory.of(h.toJson().toString()))
        for (bad in listOf(null, "", "{}", "[")) assertEquals(MovementHistory(), MovementHistory.of(bad))
    }

    @Test
    fun `shaking leaves gravity out`() {
        val s = Shaking.of(listOf(9.0, 10.0, 11.0, 10.0), 80)
        assertEquals(10.0, s.mean, 1e-9)
        assertEquals(0.7071, s.rms, 1e-4)
        assertEquals(1.0, s.peak, 1e-9)
        assertEquals("failed", codeOf { Shaking.of(emptyList(), 80) })
    }
}
