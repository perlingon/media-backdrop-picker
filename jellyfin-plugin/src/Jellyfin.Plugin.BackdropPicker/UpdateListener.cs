using System.Collections.Concurrent;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Entities.Movies;
using MediaBrowser.Controller.Entities.TV;
using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Entities;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.BackdropPicker;

/// <summary>
/// Safety net after a metadata or image update of a film or show (debounced per item):
/// 1. With "Fill with other sources" off, backdrops other fetchers added after the picker's are removed.
/// 2. The backend checks that backdrop 0 is still the picker's choice and puts it back if not.
/// </summary>
public sealed class UpdateListener : IHostedService, IDisposable
{
    private static readonly TimeSpan Delay = TimeSpan.FromSeconds(20);
    private const ItemUpdateType Relevant = ItemUpdateType.ImageUpdate | ItemUpdateType.MetadataDownload | ItemUpdateType.MetadataImport;

    private readonly ILibraryManager _library;
    private readonly PickerClient _client;
    private readonly ILogger<UpdateListener> _logger;
    private readonly ConcurrentDictionary<Guid, Timer> _pending = new();
    private readonly ConcurrentDictionary<Guid, byte> _running = new();
    private readonly CancellationTokenSource _stop = new();

    public UpdateListener(ILibraryManager library, PickerClient client, ILogger<UpdateListener> logger)
    {
        _library = library;
        _client = client;
        _logger = logger;
    }

    public Task StartAsync(CancellationToken cancellationToken)
    {
        _library.ItemUpdated += OnItemUpdated;
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken)
    {
        _library.ItemUpdated -= OnItemUpdated;
        _stop.Cancel();
        foreach (var t in _pending.Values)
        {
            t.Dispose();
        }

        _pending.Clear();
        return Task.CompletedTask;
    }

    private void OnItemUpdated(object? sender, ItemChangeEventArgs e)
    {
        try
        {
            if (e.Item is not (Movie or Series) || e.Item.IsVirtualItem || (e.UpdateReason & Relevant) == 0 || !PickerClient.IsConfigured)
            {
                return;
            }

            var id = e.Item.Id;
            _pending.AddOrUpdate(
                id,
                _ => new Timer(_ => _ = RunAsync(id), null, Delay, Timeout.InfiniteTimeSpan),
                (_, t) => { t.Change(Delay, Timeout.InfiniteTimeSpan); return t; });
        }
        catch (Exception ex)
        {
            _logger.LogWarning("Backdrop picker: update hook failed: {Message}", ex.Message);
        }
    }

    private async Task RunAsync(Guid id)
    {
        if (_pending.TryRemove(id, out var timer))
        {
            timer.Dispose();
        }

        if (!_running.TryAdd(id, 0))
        {
            return;
        }

        try
        {
            var cfg = Plugin.Instance?.Configuration;
            var item = _library.GetItemById(id);
            if (cfg is null || item is null)
            {
                return;
            }

            if (!cfg.FillWithOtherSources)
            {
                await TrimExtrasAsync(item).ConfigureAwait(false);
            }

            if (cfg.CheckAfterUpdate)
            {
                await _client.CheckAsync(id, _stop.Token).ConfigureAwait(false);
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning("Backdrop picker: after-update work for {Id} failed: {Message}", id, ex.Message);
        }
        finally
        {
            _running.TryRemove(id, out _);
        }
    }

    // Removes backdrops beyond the picker's own count. Only when the picker has images for the
    // item: for a title it has never seen, other fetchers' backdrops are kept.
    private async Task TrimExtrasAsync(BaseItem item)
    {
        var limit = PickerImageProvider.BackdropLimit(_library, item);
        var mine = await _client.GetImagesAsync(item.Id, "Backdrop", limit, _stop.Token).ConfigureAwait(false);
        var keep = mine?.Images.Count ?? 0;
        var have = item.GetImages(ImageType.Backdrop).Count();
        if (keep == 0 || have <= keep)
        {
            return;
        }

        for (var i = have - 1; i >= keep; i--)
        {
            await item.DeleteImageAsync(ImageType.Backdrop, i).ConfigureAwait(false);
        }

        _logger.LogInformation("Backdrop picker: removed {Count} extra backdrop(s) from {Name}", have - keep, item.Name);
    }

    public void Dispose()
    {
        foreach (var t in _pending.Values)
        {
            t.Dispose();
        }

        _stop.Dispose();
    }
}
