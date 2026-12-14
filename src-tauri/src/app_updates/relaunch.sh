#!/bin/sh
# EOF before confirmation means installation failed or was interrupted.
IFS= read -r result && [ "$result" = installed ] || exit 0
while kill -0 "$1" 2>/dev/null; do /bin/sleep 0.1; done
bundle=$2
shift 2
exec /usr/bin/open "$bundle" --args "$@"
