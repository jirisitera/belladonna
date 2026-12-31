#!/bin/sh
set -eu
cd "$(dirname "$0")"

add() {
    if ! grep -q "^$1=" .env; then
        echo "$1=$2" >> .env
        echo "Added $1 to .env."
    fi
}

umask 077
touch .env

[ -z "$(tail -c 1 .env)" ] || echo >> .env
add DB_PASSWORD "$(openssl rand -hex 24)"
add GRAFANA_DB_PASSWORD "$(openssl rand -hex 24)"
add GRAFANA_ADMIN_PASSWORD "$(openssl rand -hex 12)"
add FOXGLOVE_DB_PASSWORD "$(openssl rand -hex 24)"
add CLOUDFLARE_TUNNEL_TOKEN ""

umask 022
dir=nightshade/geoip
mkdir -p "$dir"

this_month=$(date +%Y-%m)
last_month=$(date -d "$(date +%Y-%m-01) -1 day" +%Y-%m)

download() {
    for month in "$this_month" "$last_month"; do
        if curl -fsSL -o "$dir/$1.new.gz" "https://download.db-ip.com/free/dbip-$1-lite-$month.mmdb.gz"; then
            gunzip -f "$dir/$1.new.gz"
            chmod 644 "$dir/$1.new"
            mv -f "$dir/$1.new" "$dir/$1.mmdb"
            echo "Downloaded $1 database ($month)."
            return 0
        fi
    done
    echo "Could not download the $1 database." >&2
    return 1
}

failed=0
download city || failed=1
download asn || failed=1
exit $failed
