using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Entities.Movies;
using MediaBrowser.Controller.Entities.TV;
using MediaBrowser.Controller.Library;
using MediaBrowser.Controller.Providers;
using MediaBrowser.Model.Dto;
using MediaBrowser.Model.Entities;
using MediaBrowser.Model.Providers;

namespace Jellyfin.Plugin.BackdropPicker;

/// <summary>
/// Image fetcher that answers only for backdrops of films, shows and seasons (plus a fallback
/// season poster). Placed first under Image fetchers, Jellyfin gets the picker's images first.
/// </summary>
public class PickerImageProvider : IRemoteImageProvider, IHasOrder
{
    public const string ProviderName = Plugin.DisplayName;

    private readonly PickerClient _client;
    private readonly ILibraryManager _library;

    public PickerImageProvider(PickerClient client, ILibraryManager library)
    {
        _client = client;
        _library = library;
    }

    public string Name => ProviderName;

    // Before the built-in fetchers when a library has no saved fetcher order.
    public int Order => -10;

    public bool Supports(BaseItem item) => item is Movie or Series or Season;

    public IEnumerable<ImageType> GetSupportedImages(BaseItem item)
        => item is Season ? new[] { ImageType.Backdrop, ImageType.Primary } : new[] { ImageType.Backdrop };

    /// <summary>The library's backdrop limit for the item's type, or null if it can't be read.</summary>
    internal static int? BackdropLimit(ILibraryManager library, BaseItem item)
    {
        try
        {
            var type = library.GetLibraryOptions(item)?.GetTypeOptions(item.GetType().Name);
            return type?.GetLimit(ImageType.Backdrop);
        }
        catch
        {
            return null;
        }
    }

    public async Task<IEnumerable<RemoteImageInfo>> GetImages(BaseItem item, CancellationToken cancellationToken)
    {
        var list = new List<RemoteImageInfo>();
        var limit = BackdropLimit(_library, item);
        if (limit != 0)
        {
            var bd = await _client.GetImagesAsync(item.Id, "Backdrop", limit, cancellationToken).ConfigureAwait(false);
            if (bd is not null)
            {
                list.AddRange(bd.Images.Select(i => ToInfo(i, ImageType.Backdrop)));
            }
        }

        if (item is Season)
        {
            var pr = await _client.GetImagesAsync(item.Id, "Primary", null, cancellationToken).ConfigureAwait(false);
            if (pr is not null)
            {
                list.AddRange(pr.Images.Select(i => ToInfo(i, ImageType.Primary)));
            }
        }

        return list;
    }

    private static RemoteImageInfo ToInfo(PickerImage i, ImageType type)
    {
        // Jellyfin sorts remote images by language and rating. All are language-neutral and get a
        // falling rating (10, 9.9, 9.8 ...), so the picker's order survives the sort.
        // Images after the first are fetched at 1280 px wide; report that size.
        int? w = i.Width, h = i.Height;
        if (type == ImageType.Backdrop && i.Rank > 0 && w is > 1280 && h is { } hh)
        {
            h = (int)Math.Round(hh * 1280.0 / w.Value);
            w = 1280;
        }

        return new RemoteImageInfo
        {
            ProviderName = ProviderName,
            Url = i.Url,
            Type = type,
            Width = w,
            Height = h,
            Language = null,
            CommunityRating = Math.Max(0, 10 - (i.Rank * 0.1)),
            VoteCount = Math.Max(0, 1000 - i.Rank),
            RatingType = RatingType.Score,
        };
    }

    // The shared HttpClient has no timeout of its own, so a stalled image host can't hold a refresh forever.
    // GetAsync reads the whole body before it returns, so the timeout covers the download too.
    public async Task<HttpResponseMessage> GetImageResponse(string url, CancellationToken cancellationToken)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        cts.CancelAfter(TimeSpan.FromMinutes(2));
        return await _client.Http.GetAsync(new Uri(url), cts.Token).ConfigureAwait(false);
    }
}
