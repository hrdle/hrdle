---
paths:
  - "android/**"
  - "shared/lan.ts"
  - "shared/lan-fixtures.json"
  - "backend/src/services/lan*.ts"
  - "backend/src/routes/lan.ts"
  - "backend/src/commands/lan.ts"
  - "backend/src/{commands,routes}/location.ts"
---

# The companion app and the LAN it reaches

`hrdle lan` -> `/api/lan` -> `/ws/lan` -> the app -> a device on the phone's
Wi-Fi. `shared/lan.ts` is the protocol; the Kotlin side cannot import it, so
both test suites read `lan-fixtures.json`. Change all three together.

## Rules

- **The phone decides.** Destination checks, approval and limits are enforced in
  the app. The server repeats some of them to fail early, and removing the app's
  copy because the server has one opens the LAN to whoever holds the server
- **Nothing is sent twice.** No retry, no resending after a reconnect, and a
  change whose answer was lost is `unknown-outcome`, never a plain failure
- What the approval screen shows is what is sent: the app holds the request it
  asked about, and pins the address it checked
- GET is approved once per device, not never: some devices switch on a GET
- A forward carries anything, so its approval covers whatever passes. Loopback
  only, and a taken port is an error rather than another port
- No URL, body, SSID or position in the server's log
- The phone's position is looked up only when `hrdle location` asks, and the app's
  switch decides, apart from the glasses app's own. The server keeps no copy of
  the companion's answer, since switching it off could not reach one

## Outside programs

- **Tailscale's Android VPN does not call `allowBypass`**, so `bindSocket` to
  Wi-Fi fails with EPERM while it is on. LAN addresses still leave over Wi-Fi by
  the ordinary route, unless the tailnet routes the same subnet, which would
  reach a device in another building. Hence the check of the socket's own address
  after connecting and before the first byte
- OkHttp repeats a request on `503` with `Retry-After: 0` even with
  `retryOnConnectionFailure(false)`; a one-shot body stops it. It also skips a
  custom `Dns` for an IP-literal host, so the address is pinned in the socket
- targetSdk 37 closes the LAN until `ACCESS_LOCAL_NETWORK` is granted
- `connectedDevice` is the service type with no daily limit; `dataSync` stops
  after six hours. The Wi-Fi's name needs fine location, and in the background
  the `location` type as well, which cannot be taken without the permission. The
  same goes for the position. The type is granted only when the service is started
  from a screen, so one Android restarted by itself has neither until the app is
  opened
- `/ws/mux` is not used because any open connection to it keeps the session list
  being built and pushed

## Without a phone

`core/src/test/.../Sim.kt` is the relay on a development machine, with a network
interface in place of the Wi-Fi (`docker0` and a container will do) and its
approvals answered by a flag:

```bash
cd android && ./gradlew :core:sim -PsimArgs="https://localhost:<port> <password> docker0 approve"
```
