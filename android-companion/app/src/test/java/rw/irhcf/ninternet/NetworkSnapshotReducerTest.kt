package rw.irhcf.ninternet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NetworkSnapshotReducerTest {
    @Test fun validatedWifiIsUsable() {
        val snapshot = NetworkSnapshotReducer.reduce(
            true, true, true, true, NetworkTransport.WIFI, 100L
        )
        assertEquals(InternetState.CONNECTED_VALIDATED, snapshot.state)
        assertEquals(false, snapshot.metered)
        assertTrue(snapshot.mayAttemptInternet)
    }

    @Test fun cellularWithoutValidationIsNotUsable() {
        val snapshot = NetworkSnapshotReducer.reduce(
            true, true, false, false, NetworkTransport.CELLULAR, 101L
        )
        assertEquals(InternetState.CONNECTED_UNVALIDATED, snapshot.state)
        assertEquals(true, snapshot.metered)
        assertFalse(snapshot.mayAttemptInternet)
    }

    @Test fun missingActiveNetworkIsDisconnected() {
        val snapshot = NetworkSnapshotReducer.reduce(
            false, false, false, null, NetworkTransport.NONE, 102L
        )
        assertEquals(InternetState.DISCONNECTED, snapshot.state)
        assertEquals(NetworkTransport.NONE, snapshot.transport)
        assertFalse(snapshot.mayAttemptInternet)
    }

    @Test fun internetCapabilityWithoutValidationRemainsUnvalidated() {
        val snapshot = NetworkSnapshotReducer.reduce(
            true, true, false, null, NetworkTransport.OTHER, 103L
        )
        assertEquals(InternetState.CONNECTED_UNVALIDATED, snapshot.state)
        assertEquals(null, snapshot.metered)
    }
}
