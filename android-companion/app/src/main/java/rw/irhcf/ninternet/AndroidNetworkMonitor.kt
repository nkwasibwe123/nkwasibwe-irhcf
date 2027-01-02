package rw.irhcf.ninternet

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Observes Android's default network. This does not choose a SIM, aggregate
 * cellular subscriptions, forward packets, or grant mobile data.
 *
 * Call start() while the owning Android component is active and stop() when
 * it is no longer needed. The callback is delivered on Android's connectivity
 * callback thread; callers should marshal UI updates to the main thread.
 */
class AndroidNetworkMonitor(
    context: Context,
    private val onSnapshot: (NetworkSnapshot) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val connectivity =
        context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    private val started = AtomicBoolean(false)

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = publish(network)
        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) =
            publish(network, caps)
        override fun onLost(network: Network) = publishDefault()
    }

    fun start() {
        if (!started.compareAndSet(false, true)) return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                connectivity.registerDefaultNetworkCallback(callback)
            } else {
                connectivity.registerNetworkCallback(
                    NetworkRequest.Builder().addCapability(
                        NetworkCapabilities.NET_CAPABILITY_INTERNET
                    ).build(),
                    callback
                )
            }
            publishDefault()
        } catch (error: RuntimeException) {
            started.set(false)
            onSnapshot(NetworkSnapshot(state = InternetState.UNKNOWN))
        }
    }

    fun stop() {
        if (!started.compareAndSet(true, false)) return
        try {
            connectivity.unregisterNetworkCallback(callback)
        } catch (_: IllegalArgumentException) {
            // Already unregistered by the platform; stopping remains idempotent.
        }
    }

    private fun publish(network: Network, supplied: NetworkCapabilities? = null) {
        val caps = supplied ?: connectivity.getNetworkCapabilities(network)
        if (caps == null) {
            onSnapshot(NetworkSnapshot(state = InternetState.UNKNOWN, observedAtEpochMillis = now()))
            return
        }
        val transport = when {
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> NetworkTransport.WIFI
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> NetworkTransport.CELLULAR
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> NetworkTransport.ETHERNET
            else -> NetworkTransport.OTHER
        }
        onSnapshot(
            NetworkSnapshotReducer.reduce(
                hasActiveNetwork = true,
                hasInternetCapability = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET),
                isValidated = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED),
                isNotMetered = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED),
                transport = transport,
                observedAtEpochMillis = now(),
            )
        )
    }

    private fun publishDefault() {
        val active = connectivity.activeNetwork
        if (active == null) {
            onSnapshot(
                NetworkSnapshotReducer.reduce(
                    hasActiveNetwork = false,
                    hasInternetCapability = false,
                    isValidated = false,
                    isNotMetered = null,
                    transport = NetworkTransport.NONE,
                    observedAtEpochMillis = now(),
                )
            )
            return
        }
        publish(active)
    }
}
