# Backdrops Enhanced

![Backdrops Enhanced](jellyfin-plugin/thumbnail.png)

Automatically filters and picks textless backdrops, and generates smart masks and backgrounds for clients that show them.

- [The Jellyfin plugin](jellyfin-plugin/README.md): what it does, setup and releases
- [PLUGIN-API.md](PLUGIN-API.md): what the plugin and clients ask the service for (in Swedish)

The plugin is thin. The work is done by the service in this repository, `backdrop-picker`, with help from
`media-image-matcher`. `install.sh` sets up the service and the plugin.
