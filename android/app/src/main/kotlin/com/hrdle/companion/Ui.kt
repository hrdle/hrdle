package com.hrdle.companion

import android.app.Activity
import android.graphics.Typeface
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

fun Activity.dp(n: Int): Int = (n * resources.displayMetrics.density).toInt()

fun Activity.column(): LinearLayout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

/** [content] scrolls, [footer] stays; both clear of the system bars and keyboard. */
fun Activity.showScreen(content: View, footer: View? = null) {
    val root = column()
    root.addView(ScrollView(this).apply { addView(content) }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
    footer?.let { root.addView(it, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) }
    root.setOnApplyWindowInsetsListener { view, insets ->
        val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
        view.setPadding(i.left + dp(20), i.top + dp(16), i.right + dp(20), i.bottom + dp(12))
        WindowInsets.CONSUMED
    }
    setContentView(root)
}

private val Activity.primary: Int
    get() {
        val value = TypedValue()
        theme.resolveAttribute(android.R.attr.textColorPrimary, value, true)
        return getColor(value.resourceId)
    }

fun Activity.text(value: CharSequence, size: Float = 16f, bold: Boolean = false, mono: Boolean = false): TextView =
    TextView(this).apply {
        text = value
        textSize = size
        // A bare TextView takes the secondary color.
        setTextColor(primary)
        typeface = when {
            mono -> Typeface.MONOSPACE
            bold -> Typeface.DEFAULT_BOLD
            else -> Typeface.DEFAULT
        }
        setPadding(0, dp(6), 0, dp(6))
    }

fun Activity.button(label: String, onClick: () -> Unit): Button = Button(this).apply {
    text = label
    isAllCaps = false
    minHeight = dp(52)
    setOnClickListener { onClick() }
}
