// A headless wallet built on the Multipaz library, for checking the SDK's wallet requests and
// response verification against an independent implementation. Test material only.

import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    kotlin("jvm") version "2.2.21"
    application
}

repositories {
    mavenCentral()
    google()
}

dependencies {
    implementation("org.multipaz:multipaz:0.102.0")
    implementation("org.multipaz:multipaz-doctypes:0.102.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-io-bytestring:0.8.2")
}

// Multipaz is built for Java 21. Any JDK from 21 up can build and run this.
kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_21
        optIn.add("kotlin.time.ExperimentalTime")
    }
}

java {
    targetCompatibility = JavaVersion.VERSION_21
}

application {
    mainClass = "org.noidentity.interop.multipaz.MainKt"
}

// gradle.lockfile pins every resolved version. After changing a dependency: gradlew dependencies --write-locks
dependencyLocking {
    lockAllConfigurations()
}
