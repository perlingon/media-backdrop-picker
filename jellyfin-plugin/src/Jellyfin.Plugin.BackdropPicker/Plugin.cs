using Jellyfin.Plugin.BackdropPicker.Configuration;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;

namespace Jellyfin.Plugin.BackdropPicker;

/// <summary>
/// Thin plugin for the backdrop picker: Jellyfin asks the picker's backend for backdrops on every
/// refresh, so a refresh recreates the picked images instead of replacing them. All image logic
/// stays in the backend.
/// </summary>
public class Plugin : BasePlugin<PluginConfiguration>, IHasWebPages
{
    public Plugin(IApplicationPaths applicationPaths, IXmlSerializer xmlSerializer)
        : base(applicationPaths, xmlSerializer)
    {
        Instance = this;
    }

    public static Plugin? Instance { get; private set; }

    public override string Name => "Backdrop Picker";

    public override Guid Id => Guid.Parse("b7e3d2a4-5c61-4f0e-9a8b-3d2c1e0f4a57");

    public override string Description =>
        "Fetches backdrops for films, shows and seasons from a backdrop picker backend, so that a "
        + "metadata refresh keeps the picked images.";

    public IEnumerable<PluginPageInfo> GetPages()
    {
        yield return new PluginPageInfo
        {
            Name = Name,
            EmbeddedResourcePath = GetType().Namespace + ".Configuration.configPage.html",
        };

        // The picker's own UI, proxied through Jellyfin (see Api/UiController.cs).
        yield return new PluginPageInfo
        {
            Name = "BackdropPickerUi",
            DisplayName = "Backdrop Picker",
            EmbeddedResourcePath = GetType().Namespace + ".Configuration.pickerPage.html",
            EnableInMainMenu = true,
            MenuSection = "server",
            MenuIcon = "wallpaper",
        };
    }
}
