package com.hrdle.companion.core

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** One question for the person holding the phone, with everything it is about. */
data class Approval(
    val id: String,
    val kind: Kind,
    /** `GET http://...`, or `192.168.1.20:5555`. */
    val target: String,
    val ip: String,
    val port: Int,
    val wifi: String?,
    val headers: List<Pair<String, String>> = emptyList(),
    val body: String = "",
    val insecure: Boolean = false,
    val idleMinutes: Int = 0,
    val expiresAt: Long = 0,
) {
    enum class Kind { FIRST_GET, CHANGE, FORWARD }
}

/**
 * What waits for an answer, and which devices may be read without asking again.
 *
 * Silence is a refusal. Everything here is dropped when the relay is switched
 * off, the server goes away or the Wi-Fi changes: a yes was about a device on
 * one network, and the same address on the next is another device.
 */
class Approvals(private val timeoutMs: Long = 90_000, private val clock: () -> Long = System::currentTimeMillis) {
    private class Waiting(val approval: Approval) {
        val done = CountDownLatch(1)
        var outcome: String = "approval-timeout"
    }

    private val waiting = LinkedHashMap<String, Waiting>()
    private val readable = HashSet<String>()

    @Volatile
    var onChange: () -> Unit = {}

    fun pending(): List<Approval> = synchronized(this) { waiting.values.map { it.approval } }

    /**
     * Blocks until answered. Returns, or throws with the reason it may not go ahead.
     * [onWaiting] runs once it can be answered and cancelled, if it has to wait.
     */
    fun require(approval: Approval, onWaiting: () -> Unit = {}) {
        val entry = synchronized(this) {
            if (approval.kind == Approval.Kind.FIRST_GET && key(approval) in readable) return
            if (waiting.size >= MAX) throw LanException("busy", "too many approvals are waiting")
            Waiting(approval.copy(expiresAt = clock() + timeoutMs)).also { waiting[approval.id] = it }
        }
        onWaiting()
        onChange()
        entry.done.await(timeoutMs, TimeUnit.MILLISECONDS)
        val outcome = synchronized(this) {
            waiting.remove(approval.id)
            entry.outcome
        }
        onChange()
        when (outcome) {
            "approved" -> return
            "denied" -> throw LanException("denied", "refused on the phone")
            "cancelled" -> throw LanException("failed", "cancelled while waiting for approval")
            else -> throw LanException("approval-timeout", "nobody approved it on the phone in time")
        }
    }

    fun answer(id: String, approved: Boolean) {
        synchronized(this) {
            val entry = waiting[id] ?: return
            settle(entry, if (approved) "approved" else "denied")
            if (!approved || entry.approval.kind != Approval.Kind.FIRST_GET) return
            readable += key(entry.approval)
            waiting.values
                .filter { it.approval.kind == Approval.Kind.FIRST_GET && key(it.approval) == key(entry.approval) }
                .forEach { settle(it, "approved") }
        }
    }

    fun cancel(id: String) = synchronized(this) { waiting[id]?.let { settle(it, "cancelled") } ?: Unit }

    fun cancelAll() = synchronized(this) { waiting.values.forEach { settle(it, "cancelled") } }

    fun forget() = synchronized(this) {
        cancelAll()
        readable.clear()
    }

    private fun settle(entry: Waiting, outcome: String) {
        if (entry.done.count == 0L) return
        entry.outcome = outcome
        entry.done.countDown()
    }

    // An unchecked certificate is a different thing to agree to.
    private fun key(a: Approval) = "${a.ip}:${a.port}:${a.insecure}"

    private companion object {
        const val MAX = 4
    }
}
