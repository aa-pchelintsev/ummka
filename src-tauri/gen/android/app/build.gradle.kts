import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

val httpCheck = providers.gradleProperty("ummkaNativeHttpCheck").orNull == "true"
// Source builds and the isolated HTTP fixture need no Firebase project.
val pushEnabled = !httpCheck && file("google-services.json").isFile
if (pushEnabled) {
    apply(plugin = "com.google.gms.google-services")
}
if (httpCheck) {
    layout.buildDirectory.set(layout.projectDirectory.dir("build/native-http-check"))
}

android {
    compileSdk = 37
    ndkVersion = "28.2.13676358"
    namespace = "muxx.ummka"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        manifestPlaceholders["pushEnabled"] = pushEnabled.toString()
        applicationId = "muxx.ummka"
        minSdk = 24
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            if (httpCheck) {
                applicationIdSuffix = ".httpcheck"
                signingConfig = signingConfigs.getByName("debug")
            }
            optimization {
               enable = true
            }
            proguardFiles(
                file("proguard-tauri.pro"),
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**", "proguard-tauri.pro")
                }.files.toTypedArray()
            )
        }
    }
    if (httpCheck) {
        sourceSets.getByName("release") {
            manifest.srcFile("src/httpCheck/AndroidManifest.xml")
            java.srcDir("src/httpCheck/java")
            res.srcDir("src/httpCheck/res")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        aidl = true
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencyLocking {
    lockAllConfigurations()
}

tasks.matching { it.name == "assembleUniversalDebug" }.configureEach {
    finalizedBy("lintUniversalDebug")
}
if (httpCheck) {
    tasks.matching { it.name == "assembleUniversalRelease" }.configureEach {
        finalizedBy("lintUniversalRelease")
    }
}

val pdfiumSupply = layout.projectDirectory.dir("../../../../vendor/pdfium-android")
val pdfiumLock = Properties().apply {
    providers.fileContents(pdfiumSupply.file("release.properties")).asText.get().reader().use { load(it) }
}
val verifierHost = System.getProperty("os.name").lowercase().let { name ->
    when {
        name.startsWith("mac") -> "macOS"
        name.startsWith("windows") -> "windows"
        name == "linux" -> "linux"
        else -> error("Unsupported PDFium verifier host: $name")
    }
}
val verifierArch = when (val arch = System.getProperty("os.arch")) {
    "aarch64", "arm64" -> "arm64"
    "x86_64", "amd64" -> "amd64"
    else -> error("Unsupported PDFium verifier architecture: $arch")
}
val verifierPlatform = "${verifierHost}_$verifierArch"
val verifierVersion = pdfiumLock.getProperty("verifier")
val verifierExtension = if (verifierHost == "linux") "tar.gz" else "zip"
val verifierName = if (verifierHost == "windows") "gh.exe" else "gh"
val verifierPackage = configurations.detachedConfiguration(
    dependencies.create("github.cli:gh:$verifierVersion:$verifierPlatform@$verifierExtension")
).apply { isTransitive = false }
val prepareVerifier = tasks.register<PreparePdfiumVerifier>("preparePdfiumVerifier") {
    archive.from(verifierPackage)
    digest.set(requireNotNull(pdfiumLock.getProperty("verifier.$verifierPlatform")))
    executable.set(layout.buildDirectory.file("pdfium-verifier/$verifierName"))
}
val webpSupply = layout.projectDirectory.dir("../../../../vendor/card-webp-android")
val webpLock = Properties().apply {
    providers.fileContents(webpSupply.file("release.properties")).asText.get().reader().use { load(it) }
}
val webpSource = configurations.detachedConfiguration(
    dependencies.create("webmproject.libwebp:libwebp:${webpLock.getProperty("libwebp.revision")}@tar.gz")
).apply { isTransitive = false }
val skcmsSource = configurations.detachedConfiguration(
    dependencies.create("skia.skcms:skcms:${webpLock.getProperty("skcms.skiaRevision")}@tar.gz")
).apply { isTransitive = false }
val prepareWebp = tasks.register<PrepareCardWebp>("prepareCardWebp") {
    supply.set(webpSupply)
    webp.from(webpSource)
    skcms.from(skcmsSource)
    sources.set(layout.buildDirectory.dir("generated/card-webp/sources"))
    assets.set(layout.buildDirectory.dir("generated/card-webp/assets"))
}
androidComponents.onVariants { variant ->
    val flavor = variant.productFlavors.single { it.first == "abi" }.second
    val abis = android.productFlavors.getByName(flavor).ndk.abiFilters.sorted()
    val artifacts = abis.map { abi ->
        val module = requireNotNull(pdfiumLock.getProperty("$abi.module")) { "Unsupported Android ABI $abi" }
        dependencies.create("bblanchon.pdfium:$module:${pdfiumLock.getProperty("version")}@tgz")
    }
    val resolved = configurations.detachedConfiguration(*artifacts.toTypedArray()).apply {
        isTransitive = false
    }
    val prepare = tasks.register<PreparePdfium>("prepare${variant.name.replaceFirstChar { it.uppercase() }}Pdfium") {
        this.abis.set(abis)
        supply.set(pdfiumSupply)
        packages.from(resolved)
        verifier.set(prepareVerifier.flatMap { it.executable })
        headers.set(layout.buildDirectory.dir("generated/pdfium/${variant.name}/include"))
    }
    variant.sources.jniLibs!!.addGeneratedSourceDirectory(prepare, PreparePdfium::jniLibs)
    variant.sources.assets!!.addGeneratedSourceDirectory(prepare, PreparePdfium::assets)
    val adapter = tasks.register<CompilePdfReader>("compile${variant.name.replaceFirstChar { it.uppercase() }}PdfReader") {
        source.set(layout.projectDirectory.file("src/main/pdf/document.c"))
        pageHeader.set(rootProject.layout.projectDirectory.file("../../native/pdf/PdfiumPage.h"))
        pdfRasterHeader.set(rootProject.layout.projectDirectory.file("../../native/pdf/PdfiumRaster.h"))
        sourceHeader.set(rootProject.layout.projectDirectory.file("../../native/pdf/PdfiumSource.h"))
        rasterHeader.set(rootProject.layout.projectDirectory.file("../../native/pdf/Raster.h"))
        headers.set(prepare.flatMap { it.headers })
        libraries.set(prepare.flatMap { it.jniLibs })
        ndk.set(androidComponents.sdkComponents.ndkDirectory)
        sdkProperties.set(androidComponents.sdkComponents.ndkDirectory.map { it.file("source.properties") })
        minSdk.set(variant.minSdk.apiLevel)
    }
    variant.sources.jniLibs!!.addGeneratedSourceDirectory(adapter, CompilePdfReader::output)
    val webp = tasks.register<CompileCardWebp>("compile${variant.name.replaceFirstChar { it.uppercase() }}CardWebp") {
        source.set(layout.projectDirectory.dir("src/main/webp"))
        dependencies.set(prepareWebp.flatMap { it.sources })
        frameSource.set(rootProject.layout.projectDirectory.file("../../native/image/WebpFrame.c"))
        frameHeader.set(rootProject.layout.projectDirectory.file("../../native/image/WebpFrame.h"))
        rasterHeader.set(rootProject.layout.projectDirectory.file("../../native/pdf/Raster.h"))
        ndk.set(androidComponents.sdkComponents.ndkDirectory)
        sdkProperties.set(androidComponents.sdkComponents.ndkDirectory.map { it.file("source.properties") })
        minSdk.set(variant.minSdk.apiLevel)
        this.abis.set(abis)
        verifyService.set(httpCheck && variant.buildType == "release")
        output.set(layout.buildDirectory.dir("generated/card-webp/${variant.name}"))
    }
    variant.sources.jniLibs!!.addGeneratedSourceDirectory(webp, CompileCardWebp::output)
    variant.sources.assets!!.addGeneratedSourceDirectory(prepareWebp, PrepareCardWebp::assets)

}

// AGP resolves Lint and device-test utilities on their own JVM classpaths.
val androidToolVersions = configurations.dependencyScope("androidToolVersions")
configurations.matching { it.name == "androidLintTool" || it.name.startsWith("unified-test-platform-") }
    .configureEach { extendsFrom(androidToolVersions.get()) }

dependencies {
    val cargoLock = providers.fileContents(layout.projectDirectory.file("../../../Cargo.lock")).asText.get()
    val verifierVersion = Regex("""(?m)^name = "rustls-platform-verifier-android"\r?\nversion = "([^"]+)"$""")
        .find(cargoLock)?.groupValues?.get(1) ?: error("Missing Android verifier in Cargo.lock")
    implementation("org.rustls:rustls-platform-verifier:$verifierVersion")
    implementation(platform("com.fasterxml.jackson:jackson-bom:2.18.12"))
    add(androidToolVersions.name, platform("io.netty:netty-bom:4.1.141.Final"))
    constraints {
        // DataStore's old Okio resolves a separate stdlib-common outside the JVM lock.
        implementation("com.squareup.okio:okio:3.18.2")
        add(androidToolVersions.name, "com.google.guava:guava:33.8.0-jre")
        add(androidToolVersions.name, "org.bouncycastle:bcpkix-jdk18on:1.87")
        add(androidToolVersions.name, "org.apache.commons:commons-lang3:3.20.0")
        add(androidToolVersions.name, "org.apache.httpcomponents:httpclient:4.5.14")
    }
    implementation("com.google.firebase:firebase-messaging:26.0.3")
    implementation("androidx.browser:browser:1.10.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.exifinterface:exifinterface:1.4.2")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
