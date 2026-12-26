using Jellyfin.Plugin.BackdropPicker.Configuration;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;

namespace Jellyfin.Plugin.BackdropPicker;

/// <summary>
/// Backdrops Enhanced, a thin plugin in front of the backdrop picker backend: Jellyfin asks the picker's backend for backdrops on every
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

    /// <summary>
    /// The name people see. The assembly, the GUID, the routes (/BackdropPicker/...) and the task keys keep the
    /// first name, since saved settings, schedules and clients depend on them.
    /// </summary>
    public const string DisplayName = "Backdrops Enhanced";

    public override string Name => DisplayName;

    public override Guid Id => Guid.Parse("b7e3d2a4-5c61-4f0e-9a8b-3d2c1e0f4a57");

    public override string Description =>
        "Automatically filters and picks textless backdrops for films, shows and seasons, and generates smart "
        + "masks and backgrounds for clients that show them.";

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
            DisplayName = DisplayName,
            EmbeddedResourcePath = GetType().Namespace + ".Configuration.pickerPage.html",
            EnableInMainMenu = true,
            MenuSection = "server",
            MenuIcon = "wallpaper",
        };
    }
}
