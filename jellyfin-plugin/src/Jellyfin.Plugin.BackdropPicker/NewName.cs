using MediaBrowser.Common.Plugins;
using MediaBrowser.Controller;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.BackdropPicker;

/// <summary>
/// What Jellyfin doesn't sort out by itself when the plugin gets a new name.
/// Libraries remember image fetchers by name, so the fetcher would be unticked everywhere: the old name is replaced
/// where a library has it, with the same tick and the same place in the order.
/// And Jellyfin tells versions of a plugin apart by name, so after an update from the catalog it would go on loading
/// the version with the old name beside this one: that one is removed (install.sh has already done so).
/// </summary>
public sealed class NewName : IHostedService
{
    private static readonly string[] OldNames = { "Backdrop Picker" };

    private readonly ILibraryManager _library;
    private readonly IPluginManager _plugins;
    private readonly IServerApplicationHost _host;
    private readonly ILogger<NewName> _logger;

    public NewName(ILibraryManager library, IPluginManager plugins, IServerApplicationHost host, ILogger<NewName> logger)
    {
        _library = library;
        _plugins = plugins;
        _host = host;
        _logger = logger;
    }

    public Task StartAsync(CancellationToken cancellationToken)
    {
        RenameFetcher();
        RemoveOldPlugin();
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    private void RenameFetcher()
    {
        try
        {
            foreach (var folder in _library.GetUserRootFolder().Children.OfType<CollectionFolder>())
            {
                var options = folder.GetLibraryOptions();
                var changed = false;
                foreach (var type in options.TypeOptions)
                {
                    type.ImageFetchers = Renamed(type.ImageFetchers, ref changed);
                    type.ImageFetcherOrder = Renamed(type.ImageFetcherOrder, ref changed);
                }

                if (changed)
                {
                    folder.UpdateLibraryOptions(options);
                    _logger.LogInformation("Image fetcher renamed to {Name} in the library {Library}", PickerImageProvider.ProviderName, folder.Name);
                }
            }
        }
        catch (Exception e)
        {
            // The settings page shows which libraries lack the fetcher
            _logger.LogWarning(e, "The image fetcher could not be renamed in the libraries");
        }
    }

    private void RemoveOldPlugin()
    {
        try
        {
            foreach (var old in _plugins.Plugins.Where(p => p.Id == Plugin.Instance?.Id && p.Version < Plugin.Instance.Version && OldNames.Contains(p.Name)).ToList())
            {
                _logger.LogWarning("Removing {Name} {Version}, which {New} replaces. Restart Jellyfin once more to unload it", old.Name, old.Version, Plugin.DisplayName);
                _plugins.RemovePlugin(old);
                _host.NotifyPendingRestart();
            }
        }
        catch (Exception e)
        {
            _logger.LogWarning(e, "The plugin's version with the old name could not be removed; remove it under Plugins");
        }
    }

    private static string[] Renamed(string[]? names, ref bool changed)
    {
        if (names is null || !names.Any(IsOld))
        {
            return names ?? Array.Empty<string>();
        }

        changed = true;
        return names.Select(n => IsOld(n) ? PickerImageProvider.ProviderName : n).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    private static bool IsOld(string name) => OldNames.Contains(name, StringComparer.OrdinalIgnoreCase);
}
