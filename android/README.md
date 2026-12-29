# Companion app

Lets the agents on a Hrdle server reach devices on the Wi-Fi the phone is on:
`hrdle lan` on the server, approvals on the phone. It can also tell the server
where the phone is (`hrdle location`), how the person is moving
(`hrdle activity`), play sound with the screen locked (`hrdle speaker`) and show
a notification that sounds and vibrates (`hrdle alert`), each when it is
switched on in the app.
Android 14 or later.

## Alerts on the G2 glasses

The Even app passes a phone's notifications on to the glasses, with the Hrdle
app for the glasses closed as well. It does so only for the apps allowed in it,
and lists only those that have notified before:

1. In Hrdle Companion, switch alerts on and press "Try an alert"
2. In the Even app, open Settings > Notifications, switch notifications on and
   allow Hrdle Companion in the list of apps
3. Press "Try an alert" again, and look at the glasses

`hrdle alert` exits 0 when the phone showed the notification. Nothing reports
back whether the glasses did.

## Building

```bash
export ANDROID_HOME=/opt/android-sdk
./gradlew :core:test :app:lintDebug   # no phone needed
./gradlew :app:assembleDebug          # app/build/outputs/apk/debug/app-debug.apk
```

`core/` is everything that does not need Android; `app/` is the service, the
screens and the Wi-Fi.

A release build is signed when `~/.config/hrdle/android-signing.properties`
holds `storeFile`, `storePassword`, `keyAlias` and `keyPassword`. An app signed
with one key does not install over one signed with another.
