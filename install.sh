#!/bin/sh
# Installerar (eller uppdaterar) backdrop-picker som en Docker-container bredvid Jellyfin.
#
#   cd /mnt/user/appdata/backdrop-picker/service && git pull && sh install.sh
#   sh install.sh --dry-run     visa bara vad som skulle göras
#
# Mappar:
#   $BASE/service   det här repot (monteras skrivskyddat som /app i containern)
#   $BASE/work      state och bildcache (textless-backdrops-state.json, overrides.json, reviewed.json,
#                   cache/ m.m.), monteras som /data. Ligger utanför repot, så git rör den aldrig.
# Ligger repot fortfarande direkt i $BASE (gamla upplägget) flyttar skriptet om allt en gång:
# state (*.json som git inte känner till, *.log och cache/) till work/, resten (repot med .git) till service/.
#
# Containern skapas alltid om (node läser inte om koden efter git pull). Jellyfin-pluginen
# installeras bara när repots jellyfin-plugin/VERSION är nyare än den som finns i Jellyfin. Den hämtas
# då som release-zip från GitHub (samma zip som plugin-repot i Jellyfin pekar på) och Jellyfin startas
# om (Jellyfin stoppas medan mapparna byts och startas sedan igen, också om ett steg misslyckas).
# Halvt borttagna pluginmappar från en tidigare körning städas bort. Har Jellyfin redan samma eller en nyare version (t.ex. uppdaterad från plugin-repot) händer inget.
#
# Allt går att styra med miljövariabler (standard inom parentes):
#   BASE (/mnt/user/appdata/backdrop-picker)  SERVICE ($BASE/service)  WORK ($BASE/work)
#   NAME (backdrop-picker)  PORT (3030)  IMAGE (node:22-alpine)
#   ENV_FILE (/mnt/user/appdata/jellyfin-scripts/ronja.env)
#   JF_JSON (/mnt/user/appdata/jellyfin-scripts/jellyfin.json)  monteras skrivskyddat som /jf/jellyfin.json
#   JELLYFIN_CONTAINER (Jellyfin)
#   PLUGINS (<Jellyfins config>/plugins eller /data/plugins)  Jellyfins plugin-mapp
#   PLUGIN=0             hoppa över pluginen
#   RESTART_JELLYFIN=0   installera pluginen men starta inte om Jellyfin
set -eu

BASE=${BASE:-/mnt/user/appdata/backdrop-picker}
SERVICE=${SERVICE:-$BASE/service}
WORK=${WORK:-$BASE/work}
NAME=${NAME:-backdrop-picker}
PORT=${PORT:-3030}
IMAGE=${IMAGE:-node:22-alpine}
ENV_FILE=${ENV_FILE:-/mnt/user/appdata/jellyfin-scripts/ronja.env}
JF_JSON=${JF_JSON:-/mnt/user/appdata/jellyfin-scripts/jellyfin.json}
JELLYFIN_CONTAINER=${JELLYFIN_CONTAINER:-Jellyfin}
REPO=perlingon/media-backdrop-picker
GUID=b7e3d2a4-5c61-4f0e-9a8b-3d2c1e0f4a57
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

say() { echo "backdrop-picker: $*"; }
die() { echo "backdrop-picker: FEL: $*" >&2; exit 1; }
run() { if [ $DRY = 1 ]; then echo "  (torrkörning) $*" >&2; else "$@"; fi; }

command -v docker >/dev/null || die "docker finns inte här"

# --- miljöfilen
[ -f "$ENV_FILE" ] || die "$ENV_FILE finns inte (kopiera ronja.env.example dit och fyll i)"
val() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1; }
[ -n "$(val JF_BASE)" ] || die "JF_BASE saknas i $ENV_FILE"
[ -n "$(val JELLYFIN_API_KEY)" ] || [ -f "$JF_JSON" ] || die "varken JELLYFIN_API_KEY i $ENV_FILE eller $JF_JSON finns"
[ -n "$(val TMDB_KEY)" ] || say "OBS: TMDB_KEY saknas i $ENV_FILE"
KEY=$(val PICKER_KEY)
if [ -z "$KEY" ]; then
    KEY=$( (openssl rand -hex 24 2>/dev/null) || od -An -tx1 -N24 /dev/urandom | tr -d ' \n')
    say "skapar PICKER_KEY i $ENV_FILE (skriv in samma nyckel i pluginens inställningar)"
    if [ $DRY = 0 ]; then
        sed -i '/^PICKER_KEY=$/d' "$ENV_FILE"
        echo "PICKER_KEY=$KEY" >> "$ENV_FILE"
    fi
fi

# --- den gamla containern bort först, så att ingen skriver state medan den flyttas
if docker inspect "$NAME" >/dev/null 2>&1; then
    say "tar bort den gamla containern $NAME (state i $WORK finns kvar)"
    run docker rm -f "$NAME" >/dev/null
fi

# --- gamla upplägget: repot direkt i $BASE. Flyttas en gång till service/ + work/.
if [ ! -e "$SERVICE" ] && [ -f "$BASE/server.js" ] && [ -d "$BASE/.git" ]; then
    say "flyttar repot i $BASE till $SERVICE och state till $WORK (en gång)"
    TRACKED=$(git -C "$BASE" ls-files 2>/dev/null || true)
    run mkdir -p "$SERVICE" "$WORK"
    for p in "$BASE"/* "$BASE"/.[!.]* "$BASE"/..?*; do
        [ -e "$p" ] || continue
        n=$(basename "$p")
        case "$n" in service|work) continue ;; esac
        if [ "$n" = cache ] || { case "$n" in *.json|*.log) true ;; *) false ;; esac && ! echo "$TRACKED" | grep -qxF "$n"; }; then
            say "  state: $n -> work/"
            run mv "$p" "$WORK/"
        else
            run mv "$p" "$SERVICE/"
        fi
    done
    say "repot ligger nu i $SERVICE; kör git pull därifrån i fortsättningen"
fi
[ -f "$SERVICE/server.js" ] || [ $DRY = 1 ] || die "$SERVICE/server.js finns inte (klona repot dit: git clone https://github.com/$REPO $SERVICE)"
run mkdir -p "$WORK"

# Skript och cron som pekar på den gamla mappen (t.ex. backdrop-watchdog.js) behöver nya sökvägar.
OLDREF=$(grep -rsoE "appdata/backdrop-picker[^ \"']*" \
    /mnt/user/appdata/jellyfin-scripts /boot/config/plugins/user.scripts/scripts 2>/dev/null \
    | grep -vE '/\.git/|backdrop-picker/(service|work)(/|$)' | cut -d: -f1 | sort -u || true)
if [ -n "$OLDREF" ]; then
    say "OBS: de här filerna nämner $BASE utan service/ eller work/; kolla sökvägarna:"
    echo "$OLDREF" | sed 's/^/  /'
fi

# --- container
JFMOUNT=""
if [ -f "$JF_JSON" ]; then JFMOUNT="-v $JF_JSON:/jf/jellyfin.json:ro"; fi
say "kod:      $SERVICE"
say "state:    $WORK"
say "miljö:    $ENV_FILE"
# shellcheck disable=SC2086
run docker run -d --name "$NAME" --restart unless-stopped \
    --env-file "$ENV_FILE" \
    -e DATA_DIR=/data \
    -p "$PORT:3000" \
    -v "$SERVICE:/app:ro" \
    -v "$WORK:/data" \
    $JFMOUNT \
    -w /app \
    "$IMAGE" node server.js >/dev/null

# --- Jellyfin-pluginen: bara när repots version är nyare än den Jellyfin har
newer() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" = "$1" ]; }
metaver() { sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$1" | head -1; }
WANT=$(cat "$SERVICE/jellyfin-plugin/VERSION" 2>/dev/null || cat "$BASE/jellyfin-plugin/VERSION" 2>/dev/null || true)
if [ -z "${PLUGINS:-}" ] && docker inspect "$JELLYFIN_CONTAINER" >/dev/null 2>&1; then
    CONFIG=$(docker inspect "$JELLYFIN_CONTAINER" --format '{{range .Mounts}}{{.Source}}|{{.Destination}}{{println}}{{end}}' \
        | awk -F'|' '$2 == "/config" { print $1 }')
    for d in "$CONFIG/plugins" "$CONFIG/data/plugins"; do
        if [ -n "$CONFIG" ] && [ -d "$d" ]; then PLUGINS=$d; break; fi
    done
fi
if [ "${PLUGIN:-1}" != 1 ]; then
    say "plugin: hoppar över (PLUGIN=0)"
elif [ -z "$WANT" ]; then
    say "plugin: hittar inte jellyfin-plugin/VERSION i $SERVICE"
elif [ -z "${PLUGINS:-}" ] || [ ! -d "$PLUGINS" ]; then
    say "plugin: hittar inte Jellyfins plugin-mapp (sätt PLUGINS); installera från plugin-repot i Jellyfin"
else
    HAVE=""; LEFT=0
    for d in "$PLUGINS"/*/; do
        if [ ! -f "${d}meta.json" ]; then
            # a half-removed folder of the plugin (no meta.json left) from an earlier failed run
            case "$(basename "$d")" in BackdropPicker_*|"Backdrop Picker_"*|"Backdrops Enhanced_"*) LEFT=1 ;; esac
            continue
        fi
        grep -q "$GUID" "${d}meta.json" || continue
        v=$(metaver "${d}meta.json")
        if [ -z "$HAVE" ] || newer "$v" "$HAVE"; then HAVE=$v; fi
    done
    INSTALL=1
    if [ -n "$HAVE" ] && ! newer "$WANT" "$HAVE"; then INSTALL=0; fi
    if [ $INSTALL = 0 ] && [ $LEFT = 0 ]; then
        say "plugin: Backdrops Enhanced $HAVE finns redan i Jellyfin (repot har $WANT), inget att göra"
    else
        OK=1
        TMP=$(mktemp -d)
        if [ $INSTALL = 1 ]; then
            say "plugin: installerar Backdrops Enhanced $WANT${HAVE:+ (ersätter $HAVE)} i $PLUGINS"
            URL="https://github.com/$REPO/releases/download/plugin-v$WANT/BackdropPicker_$WANT.zip"
            if [ $DRY = 1 ]; then
                echo "  (torrkörning) hämtar $URL" >&2
            elif ! curl -fsSL -o "$TMP/plugin.zip" "$URL"; then
                OK=0
                say "plugin: release plugin-v$WANT finns inte (än). Actions släpper den efter merge; kör install.sh igen om en stund"
            fi
        else
            say "plugin: städar halvt borttagna pluginmappar"
        fi
        if [ $OK = 1 ]; then
            DEST="$PLUGINS/BackdropPicker_$WANT"
            # Jellyfin is stopped while the folders change: a running Jellyfin writes into its plugin
            # folders, and rm then fails with "Directory not empty". The trap starts it again even if a
            # step below fails.
            RESTART=${RESTART_JELLYFIN:-1}
            if [ "$RESTART" = 1 ]; then
                say "plugin: stoppar $JELLYFIN_CONTAINER medan pluginen byts (pågående uppspelningar avbryts)"
                trap 'say "plugin: startar $JELLYFIN_CONTAINER"; run docker start "$JELLYFIN_CONTAINER" >/dev/null || true' EXIT
                run docker stop "$JELLYFIN_CONTAINER" >/dev/null
                for d in "$PLUGINS"/*/; do
                    n=$(basename "$d")
                    if [ -f "${d}meta.json" ]; then
                        # with meta.json: every version of the plugin goes when a new one is installed
                        [ $INSTALL = 1 ] && grep -q "$GUID" "${d}meta.json" || continue
                    else
                        case "$n" in BackdropPicker_*|"Backdrop Picker_"*|"Backdrops Enhanced_"*) ;; *) continue ;; esac
                    fi
                    say "plugin: tar bort $n"
                    run rm -rf "${d%/}" || say "plugin: OBS: kunde inte ta bort $d helt; ta bort den för hand"
                done
            else
                say "plugin: gamla versioner ligger kvar (Jellyfin körs); Jellyfin väljer den nyaste"
            fi
            if [ $INSTALL = 1 ]; then
                OWNER=$(stat -c %u:%g "$PLUGINS")
                run rm -rf "$DEST" || true
                run mkdir -p "$DEST"
                if command -v unzip >/dev/null; then
                    run unzip -oq "$TMP/plugin.zip" -d "$DEST"
                else
                    run docker run --rm -v "$TMP:/z:ro" -v "$DEST:/d" "$IMAGE" unzip -oq /z/plugin.zip -d /d
                fi
                run chown -R "$OWNER" "$DEST"
            fi
            if [ "$RESTART" = 1 ]; then
                trap - EXIT
                say "plugin: startar $JELLYFIN_CONTAINER"
                run docker start "$JELLYFIN_CONTAINER" >/dev/null
            else
                say "plugin: starta om Jellyfin själv för att ladda $WANT"
            fi
        fi
        rm -rf "$TMP"
    fi
fi

[ $DRY = 1 ] && exit 0

# --- hälsokoll, via serverns IP (localhost kan ge "connection reset" på Unraid)
HOST=$(hostname -I 2>/dev/null | awk '{print $1}')
URL="http://${HOST:-127.0.0.1}:$PORT"
i=0
until curl -fs -H "X-Picker-Key: $KEY" "$URL/plugin/health" >/dev/null 2>&1; do
    i=$((i + 1)); [ $i -gt 60 ] && die "tjänsten svarar inte; se docker logs $NAME"
    sleep 1
done
echo
curl -s -H "X-Picker-Key: $KEY" "$URL/plugin/health"
echo
echo
say "klart. I Jellyfin: Plugins → Backdrops Enhanced"
say "  Backend URL: http://${HOST:-<serverns-ip>}:$PORT"
say "  Key:         värdet av PICKER_KEY i $ENV_FILE"
