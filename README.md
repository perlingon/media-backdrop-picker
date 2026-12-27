# Key Art Lab

![Key Art Lab](jellyfin-plugin/thumbnail.png)

Automatically filters and picks textless backdrops, and generates smart masks and backgrounds for clients that show them.

- [The Jellyfin plugin](jellyfin-plugin/README.md): what it does, setup and releases
- [PLUGIN-API.md](PLUGIN-API.md): what the plugin and clients ask the service for (in Swedish)

It also suggests title logos: readable, in the right language, in few colours. They are shown one title at a time together
with the masked backdrop, and a logo is only replaced when you take the suggestion. The old one is kept, so it can be put back.
Other services can ask for up to three logos per title: its own, and one-tone versions for dark and for light backgrounds.

It can also make thumbs, the 16:9 pictures on cards, of a title's backdrop and logo: only where one is missing, or instead of others.
Turned off to begin with. A thumb that is replaced is kept, and put back when the setting is changed.

The plugin is thin. The work is done by the service in this repository, `backdrop-picker`, with help from
`media-image-matcher`. `install.sh` sets up the service and the plugin.
