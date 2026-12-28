#!/bin/sh
# Builds the signed bundle for Google Play. On this PC, Java has to use Windows' own
# list of trusted certificates (for the TechLoq filter) and a normal temp folder.
cd "$(dirname "$0")"
export JAVA_HOME="$(java -XshowSettings:properties -version 2>&1 | sed -n 's/.*java.home = //p' | tr -d '\r')"
SSL="-Djavax.net.ssl.trustStore=NUL -Djavax.net.ssl.trustStoreType=Windows-ROOT"
export JAVA_TOOL_OPTIONS="$SSL -Djdk.net.unixdomain.tmpdir=\"$(cygpath -m "$HOME")/.gradle/.tmp\""
exec "${GRADLE:-./gradlew}" --console=plain -Dorg.gradle.jvmargs="-Xmx2g $SSL" "$@"
