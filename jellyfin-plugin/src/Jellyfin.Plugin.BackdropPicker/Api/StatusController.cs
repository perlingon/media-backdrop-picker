using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Configuration;
using MediaBrowser.Model.Entities;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Jellyfin.Plugin.BackdropPicker.Api;

/// <summary>Status for the settings page: backend health and library settings that need attention.</summary>
[ApiController]
[Route("BackdropPicker")]
public class StatusController : ControllerBase
{
    private readonly PickerClient _client;
    private readonly ILibraryManager _library;

    public StatusController(PickerClient client, ILibraryManager library)
    {
        _client = client;
        _library = library;
    }

    [HttpGet("Status")]
    [Authorize(Policy = "RequiresElevation")]
    public async Task<ActionResult> GetStatus(CancellationToken cancellationToken)
    {
        var health = await _client.HealthAsync(cancellationToken).ConfigureAwait(false);
        var libraries = _library.GetVirtualFolders()
            .Where(f => f.CollectionType is CollectionTypeOptions.movies or CollectionTypeOptions.tvshows or CollectionTypeOptions.mixed or null)
            .Select(f => new { name = f.Name, warnings = Warnings(f) })
            .ToList();
        return Ok(new { configured = PickerClient.IsConfigured, backend = health, libraries });
    }

    internal static List<string> Warnings(VirtualFolderInfo f)
    {
        var w = new List<string>();
        var types = f.CollectionType switch
        {
            CollectionTypeOptions.movies => new[] { "Movie" },
            CollectionTypeOptions.tvshows => new[] { "Series", "Season" },
            _ => new[] { "Movie", "Series", "Season" },
        };
        foreach (var t in types)
        {
            var o = f.LibraryOptions?.GetTypeOptions(t);
            var name = PickerImageProvider.ProviderName;
            if (o is null || !o.ImageFetchers.Contains(name, StringComparer.OrdinalIgnoreCase))
            {
                w.Add($"{t}: \"{name}\" is not ticked under Image fetchers.");
                continue;
            }

            var first = o.ImageFetcherOrder.FirstOrDefault(x => o.ImageFetchers.Contains(x, StringComparer.OrdinalIgnoreCase));
            if (first is not null && !string.Equals(first, name, StringComparison.OrdinalIgnoreCase))
            {
                w.Add($"{t}: \"{name}\" is not first under Image fetchers (first is \"{first}\").");
            }

            if (o.GetLimit(ImageType.Backdrop) == 0)
            {
                w.Add($"{t}: backdrops are turned off.");
            }

            if (t == "Season")
            {
                if (!o.IsEnabled(ImageType.Primary))
                {
                    w.Add("Season: Primary (poster) is turned off; seasons without a poster look worse in clients.");
                }

                if (!o.ImageFetchers.Contains("TheMovieDb", StringComparer.OrdinalIgnoreCase))
                {
                    w.Add("Season: TheMovieDb is not ticked under Image fetchers; season posters then only come from the fallback.");
                }
            }
        }

        return w;
    }
}
