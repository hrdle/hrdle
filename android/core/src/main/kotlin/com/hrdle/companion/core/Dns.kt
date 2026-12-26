package com.hrdle.companion.core

import java.io.ByteArrayOutputStream
import java.io.DataOutputStream

/** As much of the DNS message format as mDNS discovery reads. The input is
 *  whatever a stranger's device sent, so every length is checked. */
object Dns {
    const val A = 1
    const val PTR = 12
    const val SRV = 33

    sealed interface Record { val name: String }
    data class Address(override val name: String, val ip: String) : Record
    data class Pointer(override val name: String, val target: String) : Record
    data class Service(override val name: String, val port: Int, val target: String) : Record

    fun query(questions: List<Pair<String, Int>>): ByteArray {
        val bytes = ByteArrayOutputStream()
        DataOutputStream(bytes).run {
            writeShort(0); writeShort(0); writeShort(questions.size)
            writeShort(0); writeShort(0); writeShort(0)
            for ((name, type) in questions) {
                for (label in splitName(name)) {
                    val raw = label.toByteArray()
                    writeByte(raw.size.coerceAtMost(63))
                    write(raw, 0, raw.size.coerceAtMost(63))
                }
                writeByte(0)
                writeShort(type)
                writeShort(0x8001) // Class IN, answered to this socket alone.
            }
        }
        return bytes.toByteArray()
    }

    fun parse(packet: ByteArray, length: Int = packet.size): List<Record> {
        val r = Reader(packet, length)
        val out = ArrayList<Record>()
        try {
            r.pos = 4
            val questions = r.u16()
            val records = r.u16() + r.u16() + r.u16()
            repeat(questions) { r.name(); r.skip(4) }
            repeat(records.coerceAtMost(500)) {
                val name = r.name()
                val type = r.u16()
                r.skip(6)
                val size = r.u16()
                val end = r.pos + size
                if (end > length) return out
                when (type) {
                    A -> if (size == 4) out += Address(name, (0 until 4).joinToString(".") { r.u8().toString() })
                    PTR -> out += Pointer(name, r.name())
                    SRV -> { r.skip(4); out += Service(name, r.u16(), r.name()) }
                }
                r.pos = end
            }
        } catch (_: IndexOutOfBoundsException) {
            // A malformed tail does not take the records before it along.
        }
        return out
    }

    /** Dots inside a label travel as `\.`, as instance names contain them. */
    private fun splitName(name: String): List<String> {
        val labels = ArrayList<String>()
        val current = StringBuilder()
        var i = 0
        while (i < name.length) {
            val c = name[i++]
            when {
                c == '\\' && i < name.length -> current.append(name[i++])
                c == '.' -> { labels += current.toString(); current.clear() }
                else -> current.append(c)
            }
        }
        labels += current.toString()
        return labels.filter { it.isNotEmpty() }
    }

    fun firstLabel(name: String): String = splitName(name).firstOrNull() ?: name

    private class Reader(private val data: ByteArray, private val length: Int) {
        var pos = 0

        fun u8(): Int {
            if (pos >= length) throw IndexOutOfBoundsException()
            return data[pos++].toInt() and 0xff
        }
        fun u16() = (u8() shl 8) or u8()
        fun skip(n: Int) { pos += n }

        fun name(): String {
            val out = StringBuilder()
            var resume = -1
            var jumps = 0
            while (true) {
                val n = u8()
                if (n == 0) break
                if (n and 0xc0 == 0xc0) {
                    val to = ((n and 0x3f) shl 8) or u8()
                    if (resume < 0) resume = pos
                    if (++jumps > 20) throw IndexOutOfBoundsException()
                    pos = to
                    continue
                }
                if (pos + n > length || out.length > 1000) throw IndexOutOfBoundsException()
                if (out.isNotEmpty()) out.append('.')
                out.append(String(data, pos, n, Charsets.UTF_8).replace("\\", "\\\\").replace(".", "\\."))
                pos += n
            }
            if (resume >= 0) pos = resume
            return out.toString()
        }
    }
}
