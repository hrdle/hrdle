---
paths:
  - "android/**"
  - "shared/lan.ts"
  - "shared/lan-fixtures.json"
  - "backend/src/services/lan*.ts"
  - "backend/src/routes/lan.ts"
  - "backend/src/commands/lan.ts"
  - "backend/src/{commands,routes}/location.ts"
  - "backend/src/commands/activity.ts"
  - "backend/src/commands/speaker.ts"
  - "backend/src/commands/alert.ts"
  - "backend/src/services/speaker-audio.ts"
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
- No URL, body, SSID, position, or text read aloud or shown in the server's log
- The phone's position is looked up only when `hrdle location` asks, and the app's
  switch decides, apart from the glasses app's own. The server keeps no copy of
  the companion's answer, since switching it off could not reach one
- The activity is Android's to notice: the app registers for its changes and is
  woken by them, and never polls or takes a position for it. The changes stay on
  the phone, the server keeps none, and switching it off forgets them
- **The phone opens audio from its own server only** (`hrdle speaker`), by an id
  under `/ws/lan/audio/`, and the server passes web streams through. Given a URL,
  or a playlist format such as HLS that names more of them, it would send GETs
  into the LAN nobody approved
- `hrdle alert` succeeds only when the notification is among those Android lists
  as active, since `notify()` reports nothing. Do Not Disturb is reported and not
  got around
- No taking the sound out of a video site: it breaks their terms. The server
  refuses anything that is not audio already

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
- The Activity Transition API gives no confidence, and Google does not say that
  it reports the current activity on registering. `hrdle activity` therefore takes one
  reading from the sampling API while it is asked, and removes it again. A phone
  that has long been still may not answer that one
- Playing with the screen locked needs a foreground service. `mediaPlayback` is
  taken when the relay starts and not when something plays, for the reason above.
  From targetSdk 37, on Android 17, the service must also have been started from
  a screen, so one Android restarted by itself will be silent
- ExoPlayer asks for the audio focus only for good. A text read aloud asks for it
  for a while by itself, or it is heard on top of the music
- A radio that breaks off must reach the app as a broken answer: a complete one
  is the end, and it does not connect again
- The Even app passes on to the glasses the notifications of apps allowed in it,
  and lists only apps that have notified before. It reports nothing back
- `/ws/mux` is not used because any open connection to it keeps the session list
  being built and pushed

## Without a phone

`core/src/test/.../Sim.kt` is the relay on a development machine, with a network
interface in place of the Wi-Fi (`docker0` and a container will do) and its
approvals answered by a flag:

```bash
cd android && ./gradlew :core:sim -PsimArgs="https://localhost:<port> <password> docker0 approve"
```
