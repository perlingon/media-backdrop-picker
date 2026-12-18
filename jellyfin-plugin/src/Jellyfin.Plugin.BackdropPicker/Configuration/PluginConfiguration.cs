using MediaBrowser.Model.Plugins;

namespace Jellyfin.Plugin.BackdropPicker.Configuration;

public class PluginConfiguration : BasePluginConfiguration
{
    /// <summary>Base URL of the picker backend, e.g. http://192.0.2.10:3030.</summary>
    public string BackendUrl { get; set; } = string.Empty;

    /// <summary>Shared key, sent as X-Picker-Key (same value as PICKER_KEY in the backend).</summary>
    public string ApiKey { get; set; } = string.Empty;

    /// <summary>
    /// Off: only the picker's backdrops are kept; extra backdrops other image fetchers add after a
    /// refresh are removed again. On: other fetchers may fill the remaining slots.
    /// </summary>
    public bool FillWithOtherSources { get; set; }

    /// <summary>Not on the settings page. Ask the backend to check backdrop 0 after an item update.</summary>
    public bool CheckAfterUpdate { get; set; } = true;

    /// <summary>
    /// Not on the settings page. When a film, show or season is added, ask the backend to pick its
    /// backdrops right away (after Jellyfin's first metadata fetch) instead of waiting for the nightly run.
    /// </summary>
    public bool PickForNewItems { get; set; } = true;

    /// <summary>Not on the settings page. Timeout for backend calls in the provider path.</summary>
    public int TimeoutSeconds { get; set; } = 10;
}
