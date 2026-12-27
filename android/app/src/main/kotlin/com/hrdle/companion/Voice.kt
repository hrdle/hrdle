package com.hrdle.companion

import android.content.Context
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.hrdle.companion.core.LanException
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * The phone's own text-to-speech, into files: played from a file, a text is
 * paused, stopped and heard over the lock screen as anything else is.
 */
class Voice(private val context: Context) {
    private val dir = File(context.cacheDir, "speech").apply {
        deleteRecursively()
        mkdirs()
    }
    private var engine: TextToSpeech? = null

    @Volatile
    private var waiting: Pair<String, CompletableFuture<Unit>>? = null

    /** One at a time, in the order asked. */
    @Synchronized
    fun speak(text: String, lang: String?, timeoutMs: Long): File {
        val until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        val tts = engine ?: start(until).also { engine = it }
        val known = if (lang == null) {
            // Undoes the language of the text before.
            tts.defaultVoice?.let { tts.setVoice(it) == TextToSpeech.SUCCESS } ?: tts.knows(Locale.getDefault())
        } else {
            tts.knows(Locale.forLanguageTag(lang))
        }
        if (!known) throw LanException("no-voice", "the phone has no voice for ${lang ?: "its own language"}")
        val id = UUID.randomUUID().toString()
        val done = CompletableFuture<Unit>()
        waiting = id to done
        val file = File(dir, "$id.wav")
        if (tts.synthesizeToFile(text, Bundle(), file, id) != TextToSpeech.SUCCESS) throw broken()
        try {
            wait(done, until)
        } catch (e: LanException) {
            tts.stop()
            file.delete()
            throw e
        }
        return file
    }

    private fun TextToSpeech.knows(language: Locale) = setLanguage(language) >= TextToSpeech.LANG_AVAILABLE

    private fun start(until: Long): TextToSpeech {
        val ready = CompletableFuture<Unit>()
        val tts = TextToSpeech(context) { status ->
            if (status == TextToSpeech.SUCCESS) ready.complete(Unit) else ready.completeExceptionally(broken())
        }
        tts.setOnUtteranceProgressListener(
            object : UtteranceProgressListener() {
                override fun onStart(id: String) = Unit
                override fun onDone(id: String) = answer(id) { it.complete(Unit) }
                @Deprecated("Deprecated in Java")
                override fun onError(id: String) = answer(id) { it.completeExceptionally(broken()) }
                override fun onError(id: String, code: Int) = onError(id)
                override fun onStop(id: String, interrupted: Boolean) = onError(id)
            },
        )
        try {
            wait(ready, until)
        } catch (e: LanException) {
            tts.shutdown()
            throw e
        }
        return tts
    }

    private fun answer(id: String, how: (CompletableFuture<Unit>) -> Unit) {
        waiting?.takeIf { it.first == id }?.let { how(it.second) }
    }

    private fun wait(what: CompletableFuture<Unit>, until: Long) {
        try {
            what.get(until - System.nanoTime(), TimeUnit.NANOSECONDS)
        } catch (_: TimeoutException) {
            throw LanException("timeout", "the phone's text-to-speech took too long")
        } catch (e: ExecutionException) {
            throw e.cause ?: e
        }
    }

    private fun broken() = LanException("no-voice", "the phone's text-to-speech did not work")

    /** Files already played. One being written is its writer's to delete. */
    fun clear() {
        val writing = waiting?.takeIf { !it.second.isDone }?.first
        dir.listFiles()?.filter { it.nameWithoutExtension != writing }?.forEach { it.delete() }
    }

    fun release() {
        waiting?.second?.completeExceptionally(broken())
        engine?.shutdown()
    }
}
