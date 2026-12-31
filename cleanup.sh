#!/bin/sh
set -eu
cd "$(dirname "$0")"

days=30

clean() {
    dir=$1
    shift
    if [ ! -d "$dir" ]; then
        echo "Skipped $dir, since it doesn't exist." >&2
        return
    fi
    count=$(find "$dir" -type f -mtime "+$days" "$@" -print -delete | wc -l)
    echo "Deleted $count old files from $dir."
}

clean data/log/cowrie -name "cowrie.*.*"
clean data/lib/cowrie/tty ! -name ".*"
clean data/lib/cowrie/downloads ! -name ".*"
