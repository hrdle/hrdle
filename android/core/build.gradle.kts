import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("org.jetbrains.kotlin.jvm")
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin { compilerOptions { jvmTarget.set(JvmTarget.JVM_17) } }

dependencies {
    api("com.squareup.okhttp3:okhttp:4.12.0")
    // Android carries org.json itself.
    compileOnly("org.json:json:20240303")
    testImplementation("org.json:json:20240303")
    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    testImplementation("com.squareup.okhttp3:okhttp-tls:4.12.0")
}

val shared = rootDir.resolve("../shared/lan-fixtures.json")
tasks.test {
    inputs.file(shared)
    systemProperty("lan.fixtures", shared.path)
}

// The relay on a development machine, for a run against a real server.
// Its approvals are answered by a flag, so it is a test source and never ships.
tasks.register<JavaExec>("sim") {
    classpath = sourceSets.test.get().runtimeClasspath
    mainClass.set("com.hrdle.companion.core.SimKt")
    args = (project.findProperty("simArgs") as String? ?: "").split(" ").filter { it.isNotEmpty() }
}
