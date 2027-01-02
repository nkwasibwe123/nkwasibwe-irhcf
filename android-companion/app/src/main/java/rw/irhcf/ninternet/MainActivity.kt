package rw.irhcf.ninternet

import android.app.Activity
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView

class MainActivity : Activity() {
    private lateinit var stateText: TextView
    private lateinit var transportText: TextView
    private lateinit var meteredText: TextView
    private lateinit var backendText: TextView
    private lateinit var backendButton: android.widget.Button
    private lateinit var monitor: AndroidNetworkMonitor

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "N-Internet"
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(32, 48, 32, 32)
        }
        val heading = TextView(this).apply {
            text = "Nkwasibwe N-Internet"
            textSize = 25f
            gravity = Gravity.CENTER
        }
        stateText = makeLine("Network status: checking…")
        transportText = makeLine("Transport: unknown")
        meteredText = makeLine("Metered: unknown")
        backendText = makeLine("N-Internet API: not tested")
        backendButton = android.widget.Button(this).apply {
            text = "Test N-Internet connection"
            setOnClickListener { runBackendProbe() }
        }
        val note = TextView(this).apply {
            text = "This screen observes Android's active network only. It does not combine SIM cards, provide mobile data, or bypass carrier restrictions."
            textSize = 14f
            setPadding(0, 32, 0, 0)
        }
        root.addView(heading, matchWrap())
        root.addView(stateText, matchWrap())
        root.addView(transportText, matchWrap())
        root.addView(meteredText, matchWrap())
        root.addView(backendButton, matchWrap())
        root.addView(backendText, matchWrap())
        root.addView(note, matchWrap())
        setContentView(root)

        monitor = AndroidNetworkMonitor(
            context = applicationContext,
            onSnapshot = { snapshot ->
                runOnUiThread { render(snapshot) }
            }
        )
    }

    override fun onStart() {
        super.onStart()
        if (::monitor.isInitialized) monitor.start()
    }

    override fun onStop() {
        if (::monitor.isInitialized) monitor.stop()
        super.onStop()
    }

    private fun runBackendProbe() {
        if (!::backendButton.isInitialized) return
        backendButton.isEnabled = false
        backendText.text = "N-Internet API: testing…"
        Thread {
            val result = BackendReachabilityProbe.check()
            runOnUiThread {
                backendButton.isEnabled = true
                backendText.text = if (result.reachable) {
                    "N-Internet API: reachable (HTTP ${result.httpStatus}, ${result.latencyMillis} ms)"
                } else {
                    "N-Internet API: not reachable (${result.reason ?: "unknown error"})"
                }
            }
        }.start()
    }

    private fun render(snapshot: NetworkSnapshot) {
        stateText.text = "Network status: " + when (snapshot.state) {
            InternetState.CONNECTED_VALIDATED -> "Internet validated"
            InternetState.CONNECTED_UNVALIDATED -> "Connected, not validated"
            InternetState.DISCONNECTED -> "Disconnected"
            InternetState.UNKNOWN -> "Unknown"
        }
        transportText.text = "Transport: ${snapshot.transport.name.lowercase()}"
        meteredText.text = "Metered: " + when (snapshot.metered) {
            true -> "yes"
            false -> "no"
            null -> "unknown"
        }
    }

    private fun makeLine(value: String) = TextView(this).apply {
        text = value
        textSize = 18f
        setPadding(0, 24, 0, 0)
    }

    private fun matchWrap() = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
    )
}
