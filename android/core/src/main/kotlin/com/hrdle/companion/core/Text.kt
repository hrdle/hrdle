package com.hrdle.companion.core

import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest

/** Invisible and direction-changing characters written out, so that what is
 *  approved is what is read. */
fun visible(text: String, keepLines: Boolean = false): String = buildString {
    var i = 0
    while (i < text.length) {
        val c = text.codePointAt(i)
        i += Character.charCount(c)
        val type = Character.getType(c)
        val hidden = type == Character.CONTROL.toInt() || type == Character.FORMAT.toInt() ||
            type == Character.LINE_SEPARATOR.toInt() || type == Character.PARAGRAPH_SEPARATOR.toInt() ||
            type == Character.SURROGATE.toInt() || type == Character.PRIVATE_USE.toInt() ||
            type == Character.UNASSIGNED.toInt()
        if (hidden && !(keepLines && c == '\n'.code)) append("\\u{%x}".format(c)) else appendCodePoint(c)
    }
}

/** The whole body when it is text; its size and hash when it is not. */
fun describeBody(body: ByteArray): String {
    if (body.isEmpty()) return ""
    val text = runCatching {
        Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(body)).toString()
    }.getOrNull()
    if (text != null && text.none { it < ' ' && it != '\n' && it != '\r' && it != '\t' }) return visible(text, keepLines = true)
    val hash = MessageDigest.getInstance("SHA-256").digest(body).joinToString("") { "%02x".format(it) }
    return "${body.size} bytes, SHA-256 $hash"
}
