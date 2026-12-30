import groovy.json.JsonSlurper
import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val identity = JsonSlurper().parse(rootDir.resolve("../identity.json")) as Map<*, *>

// The signing key stays outside the repository. Without it a release is unsigned.
val signing = File(System.getProperty("user.home"), ".config/${identity["configDirName"]}/android-signing.properties")

android {
    namespace = "com.hrdle.companion"
    compileSdk = 36
    buildToolsVersion = "36.1.0"
    defaultConfig {
        applicationId = "${identity["launchdPrefix"]}.companion"
        minSdk = 34
        // From 37 the LAN is closed until ACCESS_LOCAL_NETWORK is granted at run time.
        targetSdk = 36
        versionCode = 6
        versionName = "0.6.0"
        resValue("string", "app_name", "${identity["productName"]} Companion")
        resValue("string", "product", "${identity["productName"]}")
        buildConfigField("int", "SERVER_PORT", "${identity["defaultPort"]}")
    }
    buildFeatures { buildConfig = true }
    if (signing.exists()) {
        val p = Properties().apply { signing.inputStream().use { load(it) } }
        signingConfigs.create("release") {
            storeFile = file(p.getProperty("storeFile"))
            storePassword = p.getProperty("storePassword")
            keyAlias = p.getProperty("keyAlias")
            keyPassword = p.getProperty("keyPassword")
        }
        buildTypes.getByName("release").signingConfig = signingConfigs.getByName("release")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    lint { disable += listOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi") }
}
kotlin { compilerOptions { jvmTarget.set(JvmTarget.JVM_17) } }

dependencies {
    implementation(project(":core"))
    // 21.4 is compiled with a newer Kotlin than this build reads.
    implementation("com.google.android.gms:play-services-location:21.3.0")
    // Android's own MediaPlayer neither waits out a lost connection nor keeps
    // to one server.
    implementation("androidx.media3:media3-exoplayer:1.8.0")
    implementation("androidx.media3:media3-datasource-okhttp:1.8.0")
}
