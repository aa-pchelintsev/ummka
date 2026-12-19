plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "io.github.muxx.ummka.viewercheck"
    compileSdk = 37
    defaultConfig {
        applicationId = "io.github.muxx.ummka.viewercheck"
        minSdk = 24
        targetSdk = 37
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
kotlin {
    // PRs run this companion without generated Tauri sources or Firebase configuration.
    sourceSets.getByName("test").kotlin.srcDirs(
        "../app/src/main/java/muxx/ummka/push",
        "../app/src/test/java/muxx/ummka/push",
    )
    compilerOptions.jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
}

dependencies {
    testImplementation("junit:junit:4.13.2")
}
