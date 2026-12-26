#!/bin/sh
# Builds the plugin and zips it for manual install (unzip into Jellyfin's plugins folder).
set -e
cd "$(dirname "$0")"
VERSION=${VERSION:-$(cat VERSION)}
rm -rf dist && mkdir -p dist
out=dist/build
dotnet publish src/Jellyfin.Plugin.BackdropPicker -c Release -o "$out" -p:AssemblyVersion="$VERSION" -p:FileVersion="$VERSION" >/dev/null
rm -f "$out"/*.pdb
cp thumbnail.png "$out/"
cat > "$out/meta.json" <<JSON
{
  "category": "Metadata",
  "guid": "b7e3d2a4-5c61-4f0e-9a8b-3d2c1e0f4a57",
  "name": "Backdrops Enhanced",
  "description": "Automatically filters and picks textless backdrops for films, shows and seasons, and generates smart masks and backgrounds for clients that show them. A metadata refresh keeps the picked images. Needs the backdrop-picker and media-image-matcher services.",
  "overview": "Textless backdrops, picked automatically, with smart masks and backgrounds",
  "owner": "perlingon",
  "targetAbi": "12.4.0.0",
  "version": "$VERSION",
  "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "changelog": "0.5.0: the plugin is now called Backdrops Enhanced (settings, schedules and libraries follow along). New scheduled task: Generate masks and backgrounds. New titles get their masks right away. New look for the picker.",
  "status": "Active",
  "autoUpdate": false,
  "imagePath": "thumbnail.png",
  "assemblies": []
}
JSON
(cd "$out" && zip -qr "../BackdropPicker_${VERSION}.zip" .)
rm -rf "$out"
ls dist
