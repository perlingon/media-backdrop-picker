# Key Art Lab

![Key Art Lab](jellyfin-plugin/thumbnail.png)

Automatically filters and picks textless backdrops, and generates smart masks and backgrounds for clients that show them.

- [The Jellyfin plugin](jellyfin-plugin/README.md): what it does, setup and releases
- [PLUGIN-API.md](PLUGIN-API.md): what the plugin and clients ask the service for (in Swedish)

The page *Logotyper* suggests title logos: readable, in the right language, preferably in one colour. For now it is a trial,
and nothing is changed in Jellyfin.

The plugin is thin. The work is done by the service in this repository, `backdrop-picker`, with help from
`media-image-matcher`. `install.sh` sets up the service and the plugin.
