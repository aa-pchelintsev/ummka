buildscript {
    configurations.classpath { resolutionStrategy.activateDependencyLocking() }
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        constraints {
            add("classpath", "com.google.guava:guava:33.8.0-jre")
            add("classpath", "org.bitbucket.b_c:jose4j:0.9.6")
            add("classpath", "org.bouncycastle:bcpkix-jdk18on:1.87")
            add("classpath", "org.apache.commons:commons-lang3:3.20.0")
            add("classpath", "org.jdom:jdom2:2.0.6.1")
        }
        classpath("com.google.gms:google-services:4.6.0")
        classpath("com.android.tools.build:gradle:9.3.1")
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.10")
    }
}

allprojects {
    repositories {
        google()
        mavenCentral()
        exclusiveContent {
            forRepository {
                ivy {
                    url = uri("https://github.com/bblanchon/pdfium-binaries/releases/download/chromium")
                    patternLayout { artifact("[revision]/[module].[ext]") }
                    metadataSources { artifact() }
                }
            }
            filter { includeGroup("bblanchon.pdfium") }
        }
        exclusiveContent {
            forRepository {
                ivy {
                    url = uri("https://github.com/cli/cli/releases/download")
                    patternLayout { artifact("v[revision]/[module]_[revision]_[classifier].[ext]") }
                    metadataSources { artifact() }
                }
            }
            filter { includeGroup("github.cli") }
        }
        exclusiveContent {
            forRepository {
                maven {
                    url = uri("https://raw.githubusercontent.com/rustls/rustls-platform-verifier/1aa691352a5e0c215210dfc9a3c2f2078639dc91/android-release-support/maven/")
                }
            }
            filter { includeGroup("org.rustls") }
        }
        exclusiveContent {
            forRepository {
                ivy {
                    url = uri("https://codeload.github.com/webmproject/libwebp/tar.gz")
                    patternLayout { artifact("[revision]") }
                    metadataSources { artifact() }
                }
            }
            filter { includeModule("webmproject.libwebp", "libwebp") }
        }
        exclusiveContent {
            forRepository {
                ivy {
                    url = uri("https://skia.googlesource.com/skia/+archive")
                    patternLayout { artifact("[revision]/modules/[module].[ext]") }
                    metadataSources { artifact() }
                }
            }
            filter { includeModule("skia.skcms", "skcms") }
        }
    }
}

tasks.register("clean").configure {
    delete("build")
}
