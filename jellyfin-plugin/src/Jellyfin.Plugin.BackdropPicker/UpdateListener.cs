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
/// New films, shows and seasons (ItemAdded) are remembered; once Jellyfin's first metadata fetch is done
/// (no update for a while), the backend picks their backdrops right away instead of at the nightly run.
/// </summary>
public sealed class UpdateListener : IHostedService, IDisposable
{
    private static readonly TimeSpan Delay = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan NewDelay = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan NewMaxAge = TimeSpan.FromDays(1);
    private const ItemUpdateType Relevant = ItemUpdateType.ImageUpdate | ItemUpdateType.MetadataDownload | ItemUpdateType.MetadataImport;

    private readonly ILibraryManager _library;
    private readonly PickerClient _client;
    private readonly ILogger<UpdateListener> _logger;
    private readonly ConcurrentDictionary<Guid, Timer> _pending = new();
    private readonly ConcurrentDictionary<Guid, byte> _running = new();
    private readonly ConcurrentDictionary<Guid, DateTime> _new = new();
    private readonly ConcurrentDictionary<Guid, DateTime> _newShows = new();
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
        _library.ItemAdded += OnItemAdded;
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken)
    {
        _library.ItemUpdated -= OnItemUpdated;
        _library.ItemAdded -= OnItemAdded;
        _stop.Cancel();
        foreach (var t in _pending.Values)
        {
            t.Dispose();
        }

        _pending.Clear();
        return Task.CompletedTask;
    }

    private void OnItemAdded(object? sender, ItemChangeEventArgs e)
    {
        try
        {
            if (e.Item is not (Movie or Series or Season) || e.Item.IsVirtualItem || !PickerClient.IsConfigured
                || Plugin.Instance?.Configuration.PickForNewItems != true)
            {
                return;
            }

            var now = DateTime.UtcNow;
            foreach (var kv in _new.Where(kv => now - kv.Value > NewMaxAge).ToList())
            {
                _new.TryRemove(kv.Key, out _);
            }

            foreach (var kv in _newShows.Where(kv => now - kv.Value > TimeSpan.FromHours(1)).ToList())
            {
                _newShows.TryRemove(kv.Key, out _);
            }

            _new[e.Item.Id] = now;
            Schedule(e.Item.Id, NewDelay);
        }
        catch (Exception ex)
        {
            _logger.LogWarning("Backdrop picker: add hook failed: {Message}", ex.Message);
        }
    }

    private void OnItemUpdated(object? sender, ItemChangeEventArgs e)
    {
        try
        {
            if (e.Item is not (Movie or Series or Season) || e.Item.IsVirtualItem || (e.UpdateReason & Relevant) == 0 || !PickerClient.IsConfigured)
            {
                return;
            }

            var isNew = _new.ContainsKey(e.Item.Id);
            if (e.Item is Season && !isNew)
            {
                return;
            }

            Schedule(e.Item.Id, isNew ? NewDelay : Delay);
        }
        catch (Exception ex)
        {
            _logger.LogWarning("Backdrop picker: update hook failed: {Message}", ex.Message);
        }
    }

    private void Schedule(Guid id, TimeSpan delay)
    {
        _pending.AddOrUpdate(
            id,
            _ => new Timer(_ => _ = RunAsync(id), null, delay, Timeout.InfiniteTimeSpan),
            (_, t) => { t.Change(delay, Timeout.InfiniteTimeSpan); return t; });
    }

    // Returns true when the backend took over the item (it picks and writes the backdrops itself).
    private async Task<bool> HandleNewAsync(BaseItem item)
    {
        if (!_new.TryGetValue(item.Id, out var added))
        {
            return false;
        }

        // A season of a show that is itself new: the show's job fills its seasons.
        if (item is Season season && (_new.ContainsKey(season.SeriesId) || _newShows.ContainsKey(season.SeriesId)))
        {
            _new.TryRemove(item.Id, out _);
            return true;
        }

        var status = await _client.NewItemAsync(item.Id, _stop.Token).ConfigureAwait(false);
        // "noid": Jellyfin has no TMDB id yet; try again after the next update (for at most a day).
        // null: backend unreachable; same. Everything else is final.
        if ((status is null or "noid") && DateTime.UtcNow - added < NewMaxAge)
        {
            return status is null;
        }

        _new.TryRemove(item.Id, out _);
        if (status is "started" or "busy")
        {
            if (item is Series)
            {
                _newShows[item.Id] = DateTime.UtcNow;
            }

            _logger.LogInformation("Backdrop picker: new {Type} {Name}: picking backdrops", item.GetType().Name, item.Name);
            return true;
        }

        return false;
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

            if (await HandleNewAsync(item).ConfigureAwait(false) || item is Season)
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
