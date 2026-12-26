package com.hrdle.companion

import android.app.Activity
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import com.hrdle.companion.core.Approval
import com.hrdle.companion.core.visible

/**
 * One request at a time, in full. Not shown over the lock screen, so an answer
 * comes from whoever can unlock the phone.
 */
class ApprovalActivity : Activity() {
    private var shown: String? = null
    private val refresh: () -> Unit = { show() }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        show()
    }

    override fun onStart() {
        super.onStart()
        RelayService.listeners += refresh
        show()
    }

    override fun onStop() {
        RelayService.listeners -= refresh
        super.onStop()
    }

    private fun show() {
        val next = RelayService.relay?.approvals?.pending()?.firstOrNull()
        if (next == null) {
            if (shown != null) return finish()
            return showScreen(text(getString(R.string.nothing_waiting)))
        }
        if (next.id == shown) return
        shown = next.id
        val buttons = buttons(next)
        showScreen(describe(next), buttons)
        // The next request takes this one's place under the finger that just
        // answered it.
        val all = (0 until buttons.childCount).map { buttons.getChildAt(it) as Button }
        all.forEach { it.isEnabled = false }
        buttons.postDelayed({ all.forEach { it.isEnabled = true } }, 800)
    }

    private fun describe(a: Approval) = column().apply {
        val (title, note) = when (a.kind) {
            Approval.Kind.FIRST_GET -> getString(R.string.ask_read) to getString(R.string.note_read)
            Approval.Kind.CHANGE -> getString(R.string.ask_change) to getString(R.string.note_change)
            Approval.Kind.FORWARD -> getString(R.string.ask_forward) to getString(R.string.note_forward, a.idleMinutes)
        }
        addView(text(title, 22f, bold = true))
        addView(text(visible(a.target), 18f, mono = true).apply { setTextIsSelectable(true) })
        val to = "${a.ip}:${a.port}"
        if (to != a.target) field(R.string.field_to, to)
        field(R.string.field_wifi, a.wifi?.let { visible(it) } ?: getString(R.string.unknown))
        if (a.headers.isNotEmpty()) field(R.string.field_headers, a.headers.joinToString("\n") { visible("${it.first}: ${it.second}") })
        if (a.body.isNotEmpty()) field(R.string.field_body, a.body)
        if (a.insecure) addView(text(getString(R.string.note_insecure), bold = true))
        addView(text(note, 15f))
    }

    private fun LinearLayout.field(name: Int, value: String) {
        addView(text(getString(name), 13f))
        addView(text(value, 15f, mono = true))
    }

    private fun buttons(a: Approval) = LinearLayout(this).apply {
        val answer = { yes: Boolean ->
            RelayService.relay?.approvals?.answer(a.id, yes)
            Unit
        }
        for (b in listOf(button(getString(R.string.refuse)) { answer(false) }, button(getString(R.string.approve)) { answer(true) })) {
            // Another app drawing over this one could be hiding what it says.
            b.filterTouchesWhenObscured = true
            addView(b, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        }
    }
}
