# Companion app

Lets the agents on a Hrdle server reach devices on the Wi-Fi the phone is on:
`hrdle lan` on the server, approvals on the phone. It can also tell the server
where the phone is (`hrdle location`), how the person is moving
(`hrdle activity`) and play sound with the screen locked (`hrdle speaker`), each
when it is switched on in the app.
Android 14 or later.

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
